// Unstoppable Domains (.crypto, .nft, .x, .wallet, .blockchain, .bitcoin,
// .dao, .888) identity resolution.
//
// Reads the UNS ProxyReader on Polygon with eth_call. The reader's `get` returns
// the string value for a record key; we check the common Nostr record keys.
// Resolution uses a public Polygon RPC endpoint, which sees the queried name.

import { decodeDynamicString, encodeStringArg, encodeUint256, ethCall, functionSelector, namehash } from './evm';
import { extractIdentityValue, isRecognizedNostrRecord } from './identity';
import {
  providerMeta,
  type DecentralizedResolveOutcome,
} from './types';

export const UNS_PROXY_READER_POLYGON = '0x91EDd8708062bd4233f4Dd0FCE15A7cb4d500091';
export const UNS_RPC_URLS = [
  'https://polygon-bor-rpc.publicnode.com',
  'https://1rpc.io/matic',
] as const;
export const UNS_NOSTR_KEYS = ['nostr', 'social.nostr.pubkey', 'social.nostr'] as const;
const UNS_TLDS = new Set([
  'crypto',
  'nft',
  'blockchain',
  'bitcoin',
  'wallet',
  'x',
  '888',
  'dao',
]);
const TIMEOUT_MS = 9_000;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const LOCAL_PART = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

export interface ParsedUnstoppableIdentifier {
  name: string;
  subname: string | null;
  localPart: string;
  displayName: string;
}

export function looksLikeUnstoppableIdentifier(input: string): boolean {
  return parseUnstoppableIdentifier(input) !== null;
}

export function parseUnstoppableIdentifier(raw: string): ParsedUnstoppableIdentifier | null {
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
  if (!UNS_TLDS.has(tld)) return null;
  if (!labels.every((label) => LABEL.test(label))) return null;
  const displayName = localPart !== '_' ? `${localPart}@${domain}` : domain;
  return {
    name: domain,
    subname: localPart !== '_' ? `${localPart}.${domain}` : null,
    localPart,
    displayName,
  };
}

export function describeUnstoppableIdentifier(input: string): string {
  const trimmed = input.trim().replace(/^nostr:/i, '');
  if (trimmed.includes('@')) return 'Unstoppable Domains NIP-05';
  return 'Unstoppable Domains name';
}

export function encodeUnsExistsCall(name: string): string {
  const tokenId = namehash(name);
  return `0x${functionSelector('exists(uint256)')}${tokenId}`;
}

export function encodeUnsGetCall(name: string, key: string): string {
  const tokenId = namehash(name);
  return `0x${functionSelector('get(string,uint256)')}${encodeUint256(0x40)}${tokenId}${encodeStringArg(key)}`;
}

export function decodeBoolWord(result: string | null): boolean | null {
  if (!result || !/^0x[0-9a-f]+$/i.test(result)) return null;
  const hex = result.slice(2);
  if (hex.length < 64) return null;
  return /[1-9a-f]/i.test(hex.slice(0, 64));
}

async function readOnRpc(
  rpcUrl: string,
  parsed: ParsedUnstoppableIdentifier,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta('unstoppable');
  const candidates = [parsed.subname, parsed.name].filter((n): n is string => !!n);
  let sawRegistered = false;
  let malformed: string | null = null;

  for (const name of candidates) {
    const existsResult = await ethCall(
      rpcUrl,
      UNS_PROXY_READER_POLYGON,
      encodeUnsExistsCall(name),
      TIMEOUT_MS,
      signal,
    );
    const exists = existsResult ? decodeBoolWord(existsResult) : false;
    if (!exists) continue;
    sawRegistered = true;

    for (const key of UNS_NOSTR_KEYS) {
      const result = await ethCall(
        rpcUrl,
        UNS_PROXY_READER_POLYGON,
        encodeUnsGetCall(name, key),
        TIMEOUT_MS,
        signal,
      );
      if (!result) continue;
      const value = decodeDynamicString(result);
      if (value === null) {
        if (!malformed) malformed = `${key} record is not valid ABI string data`;
        continue;
      }
      if (!value.trim()) continue;
      // Subname records are the identity itself; root records may be a NIP-05 map.
      const localPart = name === parsed.name ? parsed.localPart : '_';
      const identity = extractIdentityValue(value, localPart);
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
      if (!isRecognizedNostrRecord(value) && !malformed) {
        malformed = `${key} record does not contain a valid Nostr identity`;
      }
    }
  }

  if (!sawRegistered) {
    return { status: 'name-not-found', ...meta, name: parsed.displayName };
  }
  if (malformed) {
    return { status: 'malformed-record', ...meta, name: parsed.displayName, message: malformed };
  }
  return { status: 'no-nostr-field', ...meta, name: parsed.displayName, localPart: parsed.localPart };
}

export async function resolveUnstoppable(
  identifier: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta('unstoppable');
  const parsed = parseUnstoppableIdentifier(identifier);
  if (!parsed) return { status: 'not-a-decentralized-name', identifier };
  let lastError: unknown = null;
  let sawTimeout = false;
  for (const rpcUrl of UNS_RPC_URLS) {
    try {
      return await readOnRpc(rpcUrl, parsed, signal);
    } catch (err) {
      const code = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
      if (code === 'ABORTED') return { status: 'network-error', ...meta, message: 'aborted' };
      if (err instanceof Error && err.name === 'AbortError') {
        sawTimeout = true;
        lastError = err;
        continue;
      }
      if (code === 'TIMEOUT') {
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
