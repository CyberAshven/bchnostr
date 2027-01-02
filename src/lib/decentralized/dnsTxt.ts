// Shared DNS-over-HTTPS TXT resolution for decentralized naming providers.
// Supports wildroot `_nostr` records and Nostr.Name root TXT records.

import {
  buildDnsTxtQuery,
  parseDnsTxtResponse,
  parseRootTxtNostrRecord,
  parseWildrootNostrRecord,
  toBase64Url,
} from './handshake';
import { isRecognizedNostrRecord } from './identity';
import {
  codedError,
  errorCode,
  fetchLimited,
  providerMeta,
  type DecentralizedProvider,
  type DecentralizedResolveOutcome,
} from './types';

const TIMEOUT_MS = 9_000;
const MAX_DNS_RESPONSE_BYTES = 64 * 1024;
const MAX_RELAYS = 16;

export interface DnsLookupTarget {
  provider: DecentralizedProvider;
  /** Candidate DNS names, most specific first. */
  queryNames: string[];
  /** Root name used for named-map lookups. */
  rootName: string;
  localPart: string;
  name: string;
  displayName: string;
}

interface DohResult {
  rcode: number;
  txt: string[];
}

async function queryTxtOnServer(
  name: string,
  endpoint: string,
  signal?: AbortSignal,
): Promise<DohResult> {
  const wire = buildDnsTxtQuery(name);
  const url = `${endpoint}?dns=${toBase64Url(wire)}`;
  const response = await fetchLimited(
    url,
    { method: 'GET', headers: { accept: 'application/dns-message' } },
    TIMEOUT_MS,
    MAX_DNS_RESPONSE_BYTES,
    signal,
  );
  if (!response.ok) throw codedError('NETWORK', `DoH HTTP ${response.status}`);
  let parsed;
  try {
    parsed = parseDnsTxtResponse(response.bytes, name);
  } catch (err) {
    throw codedError('NETWORK', err instanceof Error ? err.message : 'invalid DNS response');
  }
  if (parsed.rcode === 3) return { rcode: 3, txt: [] };
  if (parsed.rcode !== 0) throw codedError('NETWORK', `DoH rcode ${parsed.rcode}`);
  return { rcode: 0, txt: parsed.txt };
}

function cleanRelays(relays: string[]): string[] {
  return [...new Set(relays
    .filter((r) => /^wss?:\/\//i.test(r))
    .map((r) => r.replace(/\/+$/, '')))].slice(0, MAX_RELAYS);
}

interface LocalResult {
  outcome: DecentralizedResolveOutcome | null;
  sawRecord: boolean;
  malformed: string | null;
  notFound: boolean;
}

async function lookupOnEndpoint(
  target: DnsLookupTarget,
  endpoint: string,
  signal?: AbortSignal,
): Promise<LocalResult> {
  const meta = providerMeta(target.provider);
  let sawRecord = false;
  let malformed: string | null = null;
  let allNotFound = true;

  const candidates = target.queryNames.map((qname) => ({
    qname,
    // A subdomain query is itself the identity; the root name may use a names map.
    localPart: qname === target.rootName ? target.localPart : (target.localPart === '_' ? '_' : target.localPart),
  }));

  for (const { qname, localPart } of candidates) {
    // 1) Wildroot `_nostr.<name>` TXT convention.
    try {
      const res = await queryTxtOnServer(`_nostr.${qname}`, endpoint, signal);
      if (res.rcode === 0) {
        allNotFound = false;
        if (res.txt.length > 0) {
          const parsed = parseWildrootNostrRecord(res.txt);
          if (typeof parsed === 'object') {
            return {
              outcome: {
                status: 'success',
                ...meta,
                pubkey: parsed.pubkey,
                relays: cleanRelays(parsed.relays),
                name: target.name,
                localPart: target.localPart,
                displayName: target.displayName,
              },
              sawRecord: true,
              malformed: null,
              notFound: false,
            };
          }
          const rootStyle = parseRootTxtNostrRecord(res.txt, localPart);
          if (rootStyle) {
            return {
              outcome: {
                status: 'success',
                ...meta,
                pubkey: rootStyle.pubkey,
                relays: cleanRelays(rootStyle.relays),
                name: target.name,
                localPart: target.localPart,
                displayName: target.displayName,
              },
              sawRecord: true,
              malformed: null,
              notFound: false,
            };
          }
          if (/v\s*=\s*nostr/i.test(res.txt.join(';'))) {
            sawRecord = true;
            malformed = typeof parsed === 'string' ? parsed : 'malformed _nostr record';
          }
        }
      }
    } catch (err) {
      if (errorCode(err) === 'ABORTED') throw err;
      throw err;
    }

    // 2) Root TXT record (`nostr=npub...`, named entries or JSON).
    try {
      const res = await queryTxtOnServer(qname, endpoint, signal);
      if (res.rcode === 0) {
        allNotFound = false;
        if (res.txt.length > 0) {
          const parsed = parseRootTxtNostrRecord(res.txt, localPart);
          if (parsed) {
            return {
              outcome: {
                status: 'success',
                ...meta,
                pubkey: parsed.pubkey,
                relays: cleanRelays(parsed.relays),
                name: target.name,
                localPart: target.localPart,
                displayName: target.displayName,
              },
              sawRecord: true,
              malformed: null,
              notFound: false,
            };
          }
          const text = res.txt.join('');
          if (isRecognizedNostrRecord(text) || /nostr\s*[:=]/i.test(text) || /npub1[0-9a-z]+/i.test(text)) {
            sawRecord = true;
            if (!malformed) malformed = 'TXT record does not resolve the requested identity';
          }
        }
      }
    } catch (err) {
      if (errorCode(err) === 'ABORTED') throw err;
      throw err;
    }
  }

  return { outcome: null, sawRecord, malformed, notFound: allNotFound };
}

export async function resolveViaDoh(
  target: DnsLookupTarget,
  endpoints: readonly string[],
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta(target.provider);
  let lastError: unknown = null;
  let sawTimeout = false;
  let sawRecord = false;
  let malformed: string | null = null;
  let sawNotFound = false;

  for (const endpoint of endpoints) {
    if (signal?.aborted) return { status: 'network-error', ...meta, message: 'aborted' };
    try {
      const result = await lookupOnEndpoint(target, endpoint, signal);
      if (result.outcome) return result.outcome;
      sawRecord = sawRecord || result.sawRecord;
      malformed = malformed || result.malformed;
      sawNotFound = sawNotFound || result.notFound;
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ABORTED') return { status: 'network-error', ...meta, message: 'aborted' };
      if (code === 'TIMEOUT') sawTimeout = true;
      lastError = err;
    }
  }

  if (sawNotFound) {
    if (malformed || sawRecord) {
      if (malformed) return { status: 'malformed-record', ...meta, name: target.name, message: malformed };
      return { status: 'no-nostr-field', ...meta, name: target.name, localPart: target.localPart };
    }
    return { status: 'name-not-found', ...meta, name: target.name };
  }
  if (sawTimeout) return { status: 'timeout', ...meta };
  return {
    status: 'servers-unreachable',
    ...meta,
    message: lastError instanceof Error ? lastError.message : 'all DoH endpoints failed',
  };
}

export function buildDnsTarget(
  provider: DecentralizedProvider,
  params: {
    name: string;
    subname: string | null;
    localPart: string;
    displayName: string;
  },
): DnsLookupTarget {
  const queryNames = params.subname ? [params.subname, params.name] : [params.name];
  return {
    provider,
    queryNames,
    rootName: params.name,
    localPart: params.localPart,
    name: params.displayName,
    displayName: params.displayName,
  };
}

export { providerMeta };
