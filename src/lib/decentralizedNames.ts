// Unified decentralized naming resolver.
//
// Supported systems:
//   - Namecoin .bit / d/ / id/ (existing ElectrumX resolver)
//   - ENS .eth (text record "nostr" and ENSIP-9 addr coinType 1237)
//   - Unstoppable Domains .crypto/.nft/.x/.wallet/.blockchain/.bitcoin/.dao/.888
//   - Handshake names in explicit forms (alice/, alice.exist/, alice.hns,
//     alice@alice.hns, _@alice.hns, hns:alice) over Handshake-aware DoH.

import {
  describeNamecoinIdentifier,
  looksLikeNamecoinIdentifier,
  resolveNamecoin,
  type NamecoinResolveOutcome,
} from './namecoin';
import {
  describeEnsIdentifier,
  looksLikeEnsIdentifier,
  resolveEns,
} from './decentralized/ens';
import {
  describeHandshakeIdentifier,
  looksLikeHandshakeIdentifier,
  resolveHandshake,
} from './decentralized/handshake';
import {
  describeUnstoppableIdentifier,
  looksLikeUnstoppableIdentifier,
  resolveUnstoppable,
} from './decentralized/unstoppable';
import {
  PROVIDER_LABELS,
  providerMeta,
  type DecentralizedProvider,
  type DecentralizedResolveOutcome,
  type ProviderMeta,
} from './decentralized/types';

export type {
  DecentralizedProvider,
  DecentralizedResolveOutcome,
  ProviderMeta,
};
export {
  ENS_REGISTRY,
  ENS_RPC_URLS,
  NOSTR_COIN_TYPE,
  parseEnsIdentifier,
  resolveEns,
} from './decentralized/ens';
export {
  UNS_NOSTR_KEYS,
  UNS_PROXY_READER_POLYGON,
  UNS_RPC_URLS,
  parseUnstoppableIdentifier,
  resolveUnstoppable,
} from './decentralized/unstoppable';
export {
  HANDSHAKE_DOH_URLS,
  parseDnsTxtResponse,
  parseHandshakeIdentifier,
  parseRootTxtNostrRecord,
  parseWildrootNostrRecord,
  resolveHandshake,
} from './decentralized/handshake';

export function detectDecentralizedProvider(input: string): DecentralizedProvider | null {
  if (looksLikeNamecoinIdentifier(input)) return 'namecoin';
  if (looksLikeEnsIdentifier(input)) return 'ens';
  if (looksLikeUnstoppableIdentifier(input)) return 'unstoppable';
  if (looksLikeHandshakeIdentifier(input)) return 'handshake';
  return null;
}

export function looksLikeDecentralizedIdentifier(input: string): boolean {
  return detectDecentralizedProvider(input) !== null;
}

export function decentralizedProviderLabel(input: string): string {
  const provider = detectDecentralizedProvider(input);
  return provider ? PROVIDER_LABELS[provider] : 'decentralized name';
}

export function describeDecentralizedIdentifier(input: string): string {
  const provider = detectDecentralizedProvider(input);
  switch (provider) {
    case 'namecoin':
      return describeNamecoinIdentifier(input);
    case 'ens':
      return describeEnsIdentifier(input);
    case 'unstoppable':
      return describeUnstoppableIdentifier(input);
    case 'handshake':
      return describeHandshakeIdentifier(input);
    default:
      return 'Decentralized name';
  }
}

function mapNamecoinOutcome(outcome: NamecoinResolveOutcome): DecentralizedResolveOutcome {
  if (outcome.status === 'not-a-namecoin-identifier') {
    return { status: 'not-a-decentralized-name', identifier: outcome.identifier };
  }
  const meta = providerMeta('namecoin');
  switch (outcome.status) {
    case 'success':
      return { ...outcome, ...meta };
    case 'name-not-found':
      return { ...outcome, ...meta };
    case 'name-expired':
      return { ...outcome, ...meta };
    case 'no-nostr-field':
      return { ...outcome, ...meta };
    case 'malformed-record':
      return { ...outcome, ...meta };
    case 'servers-unreachable':
      return { ...outcome, ...meta };
    case 'timeout':
      return { ...outcome, ...meta };
    case 'network-error':
      return { ...outcome, ...meta };
    default:
      return { status: 'not-a-decentralized-name', identifier: '' };
  }
}

async function resolveProvider(
  provider: DecentralizedProvider,
  identifier: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  switch (provider) {
    case 'namecoin':
      return mapNamecoinOutcome(await resolveNamecoin(identifier, signal));
    case 'ens':
      return resolveEns(identifier, signal);
    case 'unstoppable':
      return resolveUnstoppable(identifier, signal);
    case 'handshake':
      return resolveHandshake(identifier, signal);
  }
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; result: DecentralizedResolveOutcome }>();
const inflight = new Map<string, Promise<DecentralizedResolveOutcome>>();

function normalizeKey(identifier: string): string {
  return identifier.trim().toLowerCase().replace(/^nostr:/, '');
}

function shouldCache(result: DecentralizedResolveOutcome): boolean {
  if (result.status === 'timeout') return false;
  if (result.status === 'servers-unreachable') return false;
  if (result.status === 'network-error') return false;
  if (result.status === 'not-a-decentralized-name') return false;
  return true;
}

export async function resolveDecentralizedName(
  identifier: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const provider = detectDecentralizedProvider(identifier);
  if (!provider) {
    return { status: 'not-a-decentralized-name', identifier };
  }
  if (signal?.aborted) {
    return { status: 'network-error', ...providerMeta(provider), message: 'aborted' };
  }
  const key = `${provider}:${normalizeKey(identifier)}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.result;

  let work = inflight.get(key);
  if (!work) {
    work = (async () => {
      try {
        const result = await resolveProvider(provider, identifier);
        if (shouldCache(result)) cache.set(key, { at: Date.now(), result });
        return result;
      } catch (err) {
        return {
          status: 'network-error' as const,
          ...providerMeta(provider),
          message: err instanceof Error ? err.message : 'lookup failed',
        };
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, work);
  }

  if (!signal) return work;
  return new Promise((resolve) => {
    const onAbort = () => {
      resolve({ status: 'network-error', ...providerMeta(provider), message: 'aborted' });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void work!.then((result) => {
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    });
  });
}
