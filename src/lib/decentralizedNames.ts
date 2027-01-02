// Unified decentralized naming resolver.
//
// Supported systems:
//   - Namecoin .bit / d/ / id/ (existing ElectrumX resolver)
//   - ENS .eth (text record "nostr" and ENSIP-9 addr coinType 1237)
//   - Unstoppable Domains .crypto/.nft/.x/.wallet/.blockchain/.bitcoin/.dao/.888
//   - Handshake names in explicit forms (alice/, alice.exist/, alice.hns,
//     alice@alice.hns, _@alice.hns, hns:alice) over Handshake-aware DoH.
//   - OpenNIC TLDs and EmerDNS (.emc etc, via OpenNIC Tier2 DoH)
//   - Solana Name Service (.sol, on-chain records via Solana JSON-RPC)

import {
  describeNamecoinIdentifier,
  parseNamecoinIdentifier,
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
  describeOpenNicIdentifier,
  looksLikeOpenNicIdentifier,
  resolveOpenNic,
} from './decentralized/opennic';
import {
  describeEmercoinIdentifier,
  looksLikeEmercoinIdentifier,
  resolveEmercoin,
} from './decentralized/emercoin';
import {
  describeSnsIdentifier,
  looksLikeSnsIdentifier,
  resolveSns,
} from './decentralized/sns';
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
export { OPENNIC_TLDS, OPENNIC_DOH_URLS, parseOpenNicIdentifier, resolveOpenNic } from './decentralized/opennic';
export { EMERCOIN_TLDS, EMERCOIN_DOH_URLS, parseEmercoinIdentifier, resolveEmercoin } from './decentralized/emercoin';
export { SNS_RPC_URLS, SNS_PROGRAM_ID, parseSnsIdentifier, resolveSns, deriveSnsDomainAddress, deriveSnsRecordAddress } from './decentralized/sns';

export function detectDecentralizedProvider(input: string): DecentralizedProvider | null {
  if (parseNamecoinIdentifier(input) !== null) return 'namecoin';
  if (looksLikeEnsIdentifier(input)) return 'ens';
  if (looksLikeUnstoppableIdentifier(input)) return 'unstoppable';
  if (looksLikeHandshakeIdentifier(input)) return 'handshake';
  if (looksLikeOpenNicIdentifier(input)) return 'opennic';
  if (looksLikeEmercoinIdentifier(input)) return 'emercoin';
  if (looksLikeSnsIdentifier(input)) return 'sns';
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
    case 'opennic':
      return describeOpenNicIdentifier(input);
    case 'emercoin':
      return describeEmercoinIdentifier(input);
    case 'sns':
      return describeSnsIdentifier(input);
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
    case 'opennic':
      return resolveOpenNic(identifier, signal);
    case 'emercoin':
      return resolveEmercoin(identifier, signal);
    case 'sns':
      return resolveSns(identifier, signal);
  }
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const OVERALL_TIMEOUT_MS = 20_000;
const cache = new Map<string, { at: number; result: DecentralizedResolveOutcome }>();
interface InflightEntry {
  promise: Promise<DecentralizedResolveOutcome>;
  controller: AbortController;
  waiters: number;
}
const inflight = new Map<string, InflightEntry>();

function normalizeKey(identifier: string): string {
  return identifier.trim().toLowerCase().replace(/^nostr:/, '');
}

function shouldCache(result: DecentralizedResolveOutcome): boolean {
  if (result.status === 'timeout') return false;
  if (result.status === 'servers-unreachable') return false;
  if (result.status === 'network-error') return false;
  if (result.status === 'not-a-decentralized-name') return false;
  if (result.status === 'malformed-record') return false;
  return true;
}

function cacheSet(key: string, result: DecentralizedResolveOutcome): void {
  const now = Date.now();
  for (const [existingKey, entry] of cache) {
    if (now - entry.at >= CACHE_TTL_MS) cache.delete(existingKey);
  }
  cache.set(key, { at: now, result });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function runWork(
  provider: DecentralizedProvider,
  identifier: string,
  key: string,
  controller: AbortController,
): Promise<DecentralizedResolveOutcome> {
  return (async () => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, OVERALL_TIMEOUT_MS);
    try {
      let result = await resolveProvider(provider, identifier, controller.signal);
      if (
        timedOut
        && result.status === 'network-error'
        && result.message === 'aborted'
      ) {
        result = { status: 'timeout', ...providerMeta(provider) };
      }
      if (shouldCache(result)) cacheSet(key, result);
      return result;
    } catch (err) {
      return {
        status: 'network-error' as const,
        ...providerMeta(provider),
        message: err instanceof Error ? err.message : 'lookup failed',
      };
    } finally {
      clearTimeout(timer);
      if (inflight.get(key)?.controller === controller) inflight.delete(key);
    }
  })();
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

  let entry = inflight.get(key);
  if (!entry) {
    const controller = new AbortController();
    const next: InflightEntry = {
      controller,
      waiters: 0,
      promise: Promise.resolve({ status: 'not-a-decentralized-name', identifier }),
    };
    next.promise = runWork(provider, identifier, key, controller);
    entry = next;
    inflight.set(key, next);
  }
  entry.waiters += 1;
  const activeEntry = entry;

  return new Promise((resolve) => {
    let settled = false;
    const release = () => {
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
    };
    const finish = (result: DecentralizedResolveOutcome) => {
      if (settled) return;
      settled = true;
      release();
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => {
      if (activeEntry.waiters <= 1) {
        activeEntry.controller.abort();
        if (inflight.get(key) === activeEntry) inflight.delete(key);
      }
      finish({ status: 'network-error', ...providerMeta(provider), message: 'aborted' });
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    void activeEntry.promise.then((result) => finish(result));
  });
}
