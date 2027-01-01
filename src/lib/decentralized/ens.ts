// ENS (.eth) identity resolution.
//
// Reads the resolver for the name from the ENS registry, then asks the
// resolver for the standard `nostr` text record (NIP-05 / AllDID convention)
// and for the ENSIP-9 multichain address at coin type 1237 (Nostr). Both
// values are accepted in npub, nprofile or 64-hex form; the text record may
// also carry a NIP-05 style names map.
//
// Resolution uses public Ethereum JSON-RPC eth_call. The RPC endpoint is a
// trusted third party for the name to record mapping and sees the queried
// name. No light-client proof is made.

import { bytesToHex } from '@noble/hashes/utils.js';
import { decodeDynamicBytes, decodeDynamicString, decodeAddressWord, encodeMultiCoinAddrCall, encodeResolverCall, encodeTextCall, ethCall, namehash } from './evm';
import { extractIdentityValue, isRecognizedNostrRecord } from './identity';
import {
  codedError,
  errorCode,
  providerMeta,
  type DecentralizedResolveOutcome,
} from './types';

export const ENS_REGISTRY = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
export const ENS_RPC_URLS = [
  'https://ethereum-rpc.publicnode.com',
  'https://cloudflare-eth.com',
  'https://1rpc.io/eth',
] as const;
export const NOSTR_COIN_TYPE = 1237;

const TIMEOUT_MS = 9_000;
const ENS_TLDS = new Set(['eth']);
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const LOCAL_PART = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

export interface ParsedEnsIdentifier {
  /** Root ENS name, e.g. example.eth */
  name: string;
  /** Optional subname to try first, e.g. alice.example.eth */
  subname: string | null;
  /** Local part for named records; "_" is the root */
  localPart: string;
  /** Human display name in the form the user typed */
  displayName: string;
}

export function looksLikeEnsIdentifier(input: string): boolean {
  return parseEnsIdentifier(input) !== null;
}

export function parseEnsIdentifier(raw: string): ParsedEnsIdentifier | null {
  if (typeof raw !== 'string') return null;
  const input = raw.trim().toLowerCase().replace(/^nostr:/, '');
  if (!input) return null;

  let localPart = '_';
  let domain = input;
  if (input.includes('@')) {
    const at = input.lastIndexOf('@');
    const local = input.slice(0, at);
    domain = input.slice(at + 1);
    if (!local || !LOCAL_PART.test(local)) return null;
    localPart = local;
  }
  domain = domain.replace(/\.$/, '');
  const labels = domain.split('.');
  if (labels.length < 2) return null;
  const tld = labels[labels.length - 1] ?? '';
  if (!ENS_TLDS.has(tld)) return null;
  if (!labels.every((label) => LABEL.test(label))) return null;
  if (localPart !== '_' && `${localPart}.${domain}`.length > 255) return null;

  const displayName = localPart !== '_' ? `${localPart}@${domain}` : domain;
  return {
    name: domain,
    subname: localPart !== '_' ? `${localPart}.${domain}` : null,
    localPart,
    displayName,
  };
}

export function describeEnsIdentifier(input: string): string {
  const trimmed = input.trim().replace(/^nostr:/i, '');
  if (trimmed.includes('@')) return 'ENS NIP-05';
  return 'ENS name';
}

export function parseNostrAddressBytes(bytes: Uint8Array): string | null {
  if (bytes.length === 32) {
    const hex = bytesToHex(bytes);
    const parsed = extractIdentityValue(hex, '_');
    return parsed?.pubkey ?? null;
  }
  const text = new TextDecoder().decode(bytes);
  const parsed = extractIdentityValue(text, '_');
  return parsed?.pubkey ?? null;
}

async function resolveNameOnRpc(
  parsed: ParsedEnsIdentifier,
  rpcUrl: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta('ens');
  const toAddress = (word: string) => word.toLowerCase();
  const tryNames = [parsed.subname, parsed.name].filter((n): n is string => !!n);
  let sawResolver = false;
  let malformed: string | null = null;

  for (const name of tryNames) {
    const node = namehash(name);
    const resolverResult = await ethCall(rpcUrl, ENS_REGISTRY, encodeResolverCall(node), TIMEOUT_MS, signal);
    const resolver = resolverResult ? decodeAddressWord(resolverResult) : null;
    if (!resolver) continue;
    sawResolver = true;
    const resolverAddress = toAddress(resolver);

    // 1) text record "nostr" (and the "social.nostr.pubkey" key used by some ENS wildcard resolvers)
    const queryLocalPart = name === parsed.subname ? '_' : parsed.localPart;
    for (const key of ['nostr', 'social.nostr.pubkey']) {
      const textResult = await ethCall(rpcUrl, resolverAddress, encodeTextCall(node, key), TIMEOUT_MS, signal);
      if (!textResult) continue;
      const text = decodeDynamicString(textResult);
      if (text === null) {
        malformed = `${key} record is not valid ABI string data`;
        continue;
      }
      if (!text.trim()) continue;
      const identity = extractIdentityValue(text, queryLocalPart);
      if (identity) {
        return {
          status: 'success',
          ...meta,
          pubkey: identity.pubkey,
          relays: identity.relays,
          name: parsed.displayName,
          localPart: parsed.localPart,
          displayName: parsed.displayName,
        };
      }
      if (!isRecognizedNostrRecord(text) && !malformed) {
        malformed = `${key} record does not contain a valid Nostr identity`;
      }
    }

    // 2) ENSIP-9 multichain addr for coinType 1237 (Nostr).
    if (queryLocalPart === '_') {
      const addrResult = await ethCall(
        rpcUrl,
        resolverAddress,
        encodeMultiCoinAddrCall(node, NOSTR_COIN_TYPE),
        TIMEOUT_MS,
        signal,
      );
      if (addrResult) {
        const bytes = decodeDynamicBytes(addrResult);
        if (bytes && bytes.length > 0) {
          const pubkey = parseNostrAddressBytes(bytes);
          if (pubkey) {
            return {
              status: 'success',
              ...meta,
              pubkey,
              relays: [],
              name: parsed.displayName,
              localPart: parsed.localPart,
              displayName: parsed.displayName,
            };
          }
          if (!malformed) malformed = 'addr coinType 1237 is not a valid Nostr public key';
        }
      }
    }
  }

  if (!sawResolver) {
    return { status: 'name-not-found', ...meta, name: parsed.displayName };
  }
  if (malformed) {
    return { status: 'malformed-record', ...meta, name: parsed.displayName, message: malformed };
  }
  return { status: 'no-nostr-field', ...meta, name: parsed.displayName, localPart: parsed.localPart };
}

export async function resolveEns(
  identifier: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta('ens');
  const parsed = parseEnsIdentifier(identifier);
  if (!parsed) return { status: 'not-a-decentralized-name', identifier };
  let lastError: unknown = null;
  let sawTimeout = false;
  for (const rpcUrl of ENS_RPC_URLS) {
    try {
      return await resolveNameOnRpc(parsed, rpcUrl, signal);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ABORTED') return { status: 'network-error', ...meta, message: 'aborted' };
      if (code === 'TIMEOUT' || (err instanceof Error && err.name === 'AbortError')) {
        sawTimeout = true;
        lastError = err;
        continue;
      }
      lastError = err;
    }
  }
  if (sawTimeout) return { status: 'timeout', ...meta };
  return {
    status: 'servers-unreachable',
    ...meta,
    message: lastError instanceof Error ? lastError.message : 'all RPC endpoints failed',
  };
}

export function ensNamehashForTest(name: string): string {
  try {
    return `0x${namehash(name)}`;
  } catch (err) {
    throw codedError('NAME_INVALID', err instanceof Error ? err.message : String(err));
  }
}
