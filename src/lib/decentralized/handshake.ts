// Handshake name resolution for Nostr identities.
//
// Reads Handshake TXT records through Handshake-aware DoH endpoints:
//   1. `_nostr.<name>` with the wildroot/hns-nostr convention:
//        v=nostr1;pubkey=<64-hex>;epoch=<n>;relay=wss://...
//   2. The root TXT record with the Nostr.Name convention:
//        nostr:npub1... / nostr=npub1... / bare npub or 64-hex,
//        and optional nostrN:/nostrnameN: pairs for named entries.
//
// Inputs use an explicit Handshake form to avoid treating every single search
// word as a name: `alice/`, `alice.exist/`, `alice.hns`, `alice@alice.hns`,
// `_@alice.hns`, or `hns:alice`.

import { extractIdentityValue } from './identity';
import {
  codedError,
  errorCode,
  fetchLimited,
  providerMeta,
  type DecentralizedResolveOutcome,
} from './types';

export const HANDSHAKE_DOH_URLS = [
  'https://query.hns.one/dns-query',
  'https://query.hdns.io/dns-query',
] as const;

const DNS_TYPE_TXT = 16;
const DNS_CLASS_IN = 1;
const TIMEOUT_MS = 9_000;
const HEX64 = /^[0-9a-f]{64}$/i;
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i;
const LOCAL_PART = /^[a-z0-9_][a-z0-9_-]{0,62}$/i;
const MAX_DNS_NAME_BYTES = 255;
const MAX_DNS_RESPONSE_BYTES = 64 * 1024;
const MAX_DNS_ANSWERS = 32;
const MAX_DNS_TXT_CHARS = 8 * 1024;
const MAX_RELAYS = 16;

export interface ParsedHandshakeIdentifier {
  /** DNS name for a subdomain identity, e.g. carol.exist; same as apexName for root */
  hnsName: string;
  /** Apex Handshake name, e.g. exist for carol@exist */
  apexName: string;
  localPart: string;
  displayName: string;
}

export function looksLikeHandshakeIdentifier(input: string): boolean {
  return parseHandshakeIdentifier(input) !== null;
}

export function parseHandshakeIdentifier(raw: string): ParsedHandshakeIdentifier | null {
  if (typeof raw !== 'string') return null;
  let input = raw.trim().toLowerCase().replace(/^nostr:/, '');
  if (!input) return null;
  let explicit = false;
  if (input.startsWith('hns://')) {
    input = input.slice('hns://'.length);
    explicit = true;
  } else if (input.startsWith('hns:')) {
    input = input.slice('hns:'.length);
    explicit = true;
  }
  if (!input) return null;
  if (input.endsWith('/')) {
    explicit = true;
    input = input.replace(/\/+$/, '');
  }
  if (!input) return null;

  let localPart = '_';
  let domain = input;
  if (input.includes('@')) {
    const at = input.lastIndexOf('@');
    localPart = input.slice(0, at);
    domain = input.slice(at + 1);
    if (!localPart || (localPart !== '_' && !LOCAL_PART.test(localPart))) return null;
  }
  if (domain.endsWith('.hns')) {
    domain = domain.slice(0, -4);
    explicit = true;
  }
  if (!domain) return null;
  const labels = domain.split('.');
  if (!labels.every((label) => LABEL.test(label))) return null;
  if (domain.length > MAX_DNS_NAME_BYTES - 2) return null;

  if (!explicit) return null;
  const apexName = domain;
  const hnsName = localPart !== '_' && localPart !== ''
    ? `${localPart}.${domain}`
    : domain;
  if (hnsName.length > MAX_DNS_NAME_BYTES - 2) return null;
  const displayName = localPart !== '_' && localPart !== ''
    ? `${localPart}@${domain}`
    : domain;
  return {
    hnsName,
    apexName,
    localPart: localPart === '_' ? '_' : localPart,
    displayName,
  };
}

export function describeHandshakeIdentifier(input: string): string {
  const trimmed = input.trim().replace(/^nostr:/i, '');
  if (trimmed.includes('@')) return 'Handshake NIP-05';
  return 'Handshake name';
}

// ── DNS wire format ───────────────────────────────────────────────────

export function buildDnsTxtQuery(name: string): Uint8Array {
  const labels = name.trim().toLowerCase().replace(/\.$/, '').split('.');
  if (
    !labels.length
    || labels.some((label) => !LABEL.test(label) || label.length > 63)
    || labels.reduce((n, label) => n + 1 + label.length, 0) + 1 > MAX_DNS_NAME_BYTES
  ) {
    throw new Error('invalid DNS name');
  }
  const encodedLabels = labels.map((label) => new TextEncoder().encode(label));
  const questionLength = encodedLabels.reduce((n, label) => n + 1 + label.length, 1) + 4;
  const out = new Uint8Array(12 + questionLength);
  // ID 0 (RFC 8484 §4.1), RD=1, one question.
  out[2] = 0x01;
  out[4] = 0x00;
  out[5] = 0x01;
  let offset = 12;
  for (const label of encodedLabels) {
    out[offset++] = label.length;
    out.set(label, offset);
    offset += label.length;
  }
  out[offset++] = 0;
  out[offset++] = 0;
  out[offset++] = DNS_TYPE_TXT;
  out[offset++] = 0;
  out[offset] = DNS_CLASS_IN;
  return out;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

interface DnsNameResult {
  name: string;
  next: number;
}

function readDnsName(data: Uint8Array, start: number): DnsNameResult {
  const labels: string[] = [];
  let offset = start;
  let pointerNext: number | null = null;
  let jumps = 0;
  while (true) {
    if (offset >= data.length) throw new Error('DNS name truncated');
    const len = data[offset]!;
    if (len === 0) {
      offset += 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= data.length) throw new Error('DNS pointer truncated');
      const pointer = ((len & 0x3f) << 8) | data[offset + 1]!;
      if (pointerNext === null) pointerNext = offset + 2;
      offset = pointer;
      jumps += 1;
      if (jumps > 16) throw new Error('DNS compression loop');
      continue;
    }
    if ((len & 0xc0) !== 0) throw new Error('Unsupported DNS label type');
    const end = offset + 1 + len;
    if (end > data.length) throw new Error('DNS label truncated');
    labels.push(new TextDecoder().decode(data.slice(offset + 1, end)));
    offset = end;
  }
  return { name: labels.join('.').toLowerCase(), next: pointerNext ?? offset };
}

export interface DnsTxtResponse {
  rcode: number;
  txt: string[];
}

export function parseDnsTxtResponse(data: Uint8Array, expectedName?: string): DnsTxtResponse {
  if (data.length < 12) throw new Error('DNS response truncated');
  if (data.length > MAX_DNS_RESPONSE_BYTES) throw new Error('DNS response too large');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const qdcount = view.getUint16(4);
  const ancount = view.getUint16(6);
  if (qdcount > 4 || ancount > MAX_DNS_ANSWERS) throw new Error('DNS response has too many records');
  const flags = view.getUint16(2);
  const rcode = flags & 0x0f;
  let offset = 12;
  for (let i = 0; i < qdcount; i += 1) {
    const q = readDnsName(data, offset);
    offset = q.next;
    if (offset + 4 > data.length) throw new Error('DNS question truncated');
    const qtype = view.getUint16(offset);
    offset += 4;
    if (
      expectedName &&
      i === 0 &&
      (q.name !== expectedName.trim().toLowerCase().replace(/\.$/, '') || qtype !== DNS_TYPE_TXT)
    ) {
      throw new Error('DNS response does not match the question');
    }
  }
  const txt: string[] = [];
  let totalChars = 0;
  for (let i = 0; i < ancount; i += 1) {
    const rr = readDnsName(data, offset);
    offset = rr.next;
    if (offset + 10 > data.length) throw new Error('DNS answer truncated');
    const type = view.getUint16(offset);
    const klass = view.getUint16(offset + 2);
    const rdlength = view.getUint16(offset + 8);
    offset += 10;
    const rdataEnd = offset + rdlength;
    if (rdataEnd > data.length) throw new Error('DNS rdata truncated');
    if (type === DNS_TYPE_TXT && klass === DNS_CLASS_IN) {
      const chunks: string[] = [];
      let p = offset;
      let recordChars = 0;
      while (p < rdataEnd) {
        const len = data[p]!;
        p += 1;
        if (p + len > rdataEnd) throw new Error('DNS TXT chunk truncated');
        const chunk = new TextDecoder().decode(data.slice(p, p + len));
        recordChars += chunk.length;
        totalChars += chunk.length;
        if (recordChars > MAX_DNS_TXT_CHARS || totalChars > MAX_DNS_TXT_CHARS) {
          throw new Error('DNS TXT record too large');
        }
        chunks.push(chunk);
        p += len;
      }
      txt.push(chunks.join(''));
    }
    offset = rdataEnd;
  }
  return { rcode, txt };
}

// ── Record parsing ────────────────────────────────────────────────────

export interface HandshakeNostrRecord {
  pubkey: string;
  relays: string[];
  epoch: number;
}

/** Parse the wildroot `_nostr` TXT record format. */
export function parseWildrootNostrRecord(txtStrings: string[]): HandshakeNostrRecord | string {
  if (!Array.isArray(txtStrings) || txtStrings.length === 0) return 'no _nostr TXT record';
  let version: string | null = null;
  let pubkey: string | null = null;
  let epochValue: string | null = null;
  const relays: string[] = [];

  for (const raw of txtStrings) {
    const str = String(raw).trim();
    if (!str) continue;
    for (const partRaw of str.split(';')) {
      const part = partRaw.trim();
      if (!part) continue;
      const eq = part.indexOf('=');
      if (eq === -1) {
        if (/^wss?:\/\//i.test(part)) relays.push(part);
        continue;
      }
      const key = part.slice(0, eq).trim().toLowerCase();
      const value = part.slice(eq + 1).trim();
      if (key === 'v') version = value;
      else if (key === 'pubkey') pubkey = value.toLowerCase();
      else if (key === 'epoch') epochValue = value;
      else if (key === 'relay' && value) relays.push(value);
    }
  }
  if (version !== 'nostr1') return `unsupported record version ${version || '(none)'}`;
  if (!pubkey || !HEX64.test(pubkey) || /^0+$/.test(pubkey)) {
    return 'missing or malformed pubkey (need 64-hex)';
  }
  if (epochValue === null || !/^\d+$/.test(epochValue)) {
    return 'missing or malformed epoch';
  }
  const epoch = Number(epochValue);
  const cleanRelays = [...new Set(
    relays
      .filter((r) => /^wss?:\/\//i.test(r))
      .map((r) => r.replace(/\/+$/, '')),
  )].slice(0, MAX_RELAYS);
  return { pubkey, relays: cleanRelays, epoch };
}

/**
 * Parse the Nostr.Name root TXT convention:
 *   nostr:npub1...  nostr=npub1...  bare npub/hex
 *   nostr1:npub1... + nostrname1:alice   (named entries)
 */
export function parseRootTxtNostrRecord(
  txtStrings: string[],
  localPart = '_',
): { pubkey: string; relays: string[] } | null {
  const entries = new Map<string, { pubkey?: string; name?: string }>();
  let bareRoot: { pubkey: string; relays: string[] } | null = null;

  const getEntry = (suffix: string) => {
    if (entries.size >= 64 && !entries.has(suffix)) return {};
    let entry = entries.get(suffix);
    if (!entry) {
      entry = {};
      entries.set(suffix, entry);
    }
    return entry;
  };

  for (const raw of txtStrings) {
    const text = String(raw).trim();
    if (!text) continue;

    const nameMatch = /^nostrname(\d*)\s*[:=]\s*(.+)$/i.exec(text);
    if (nameMatch) {
      const suffix = nameMatch[1] ?? '';
      getEntry(suffix).name = (nameMatch[2] ?? '').trim().toLowerCase();
      continue;
    }
    const numbered = /^nostr(\d+)\s*[:=]\s*(.+)$/i.exec(text);
    if (numbered) {
      const suffix = numbered[1] ?? '';
      getEntry(suffix).pubkey = (numbered[2] ?? '').trim();
      continue;
    }
    const root = /^nostr\s*[:=]\s*(.+)$/i.exec(text);
    if (root) {
      const identity = extractIdentityValue((root[1] ?? '').trim(), '_');
      if (identity) bareRoot = identity;
      continue;
    }
    const identity = extractIdentityValue(text, '_');
    if (identity && !bareRoot) bareRoot = identity;
  }

  if (localPart === '_') {
    if (bareRoot) return bareRoot;
    const plain = entries.get('');
    if (plain?.pubkey) {
      const identity = extractIdentityValue(plain.pubkey, '_');
      if (identity) return identity;
    }
    return null;
  }

  for (const entry of entries.values()) {
    if (entry.name !== localPart) continue;
    if (!entry.pubkey) continue;
    const identity = extractIdentityValue(entry.pubkey, '_');
    if (identity) return identity;
  }
  return null;
}

// ── DoH transport ────────────────────────────────────────────────────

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
  if (!response.ok) {
    throw codedError('NETWORK', `DoH HTTP ${response.status}`);
  }
  let parsed: DnsTxtResponse;
  try {
    parsed = parseDnsTxtResponse(response.bytes, name);
  } catch (err) {
    if (errorCode(err) === 'TOO_LARGE') throw err;
    throw codedError('NETWORK', err instanceof Error ? err.message : 'invalid DNS response');
  }
  if (parsed.rcode === 3) return { rcode: 3, txt: [] };
  if (parsed.rcode !== 0) {
    throw codedError('NETWORK', `DoH rcode ${parsed.rcode}`);
  }
  return { rcode: 0, txt: parsed.txt };
}

async function queryTxtWithFallback(
  name: string,
  signal?: AbortSignal,
): Promise<DohResult> {
  let lastError: unknown = null;
  let sawTimeout = false;
  for (const endpoint of HANDSHAKE_DOH_URLS) {
    try {
      return await queryTxtOnServer(name, endpoint, signal);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ABORTED') throw err;
      if (code === 'TIMEOUT') sawTimeout = true;
      lastError = err;
    }
  }
  if (sawTimeout) throw codedError('TIMEOUT', 'DoH timeout');
  throw codedError(
    'SERVERS_UNREACHABLE',
    lastError instanceof Error ? lastError.message : 'all DoH endpoints failed',
  );
}

async function resolveOnNetwork(
  parsed: ParsedHandshakeIdentifier,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta('handshake');
  const candidates: Array<{ lookupName: string; localPart: string; allowWildroot: boolean }> = [];
  if (parsed.localPart !== '_' && parsed.hnsName !== parsed.apexName) {
    // Wildroot subname records live at _nostr.<local>.<domain>.
    candidates.push({ lookupName: parsed.hnsName, localPart: '_', allowWildroot: true });
    // Nostr.Name apex records keep named entries at the apex TXT record.
    candidates.push({ lookupName: parsed.apexName, localPart: parsed.localPart, allowWildroot: false });
  } else {
    candidates.push({ lookupName: parsed.apexName, localPart: parsed.localPart, allowWildroot: true });
  }

  let malformed: string | null = null;
  let sawExistingName = false;

  for (const candidate of candidates) {
    if (candidate.allowWildroot) {
      const nostrName = `_nostr.${candidate.lookupName}`;
      // A 247+ char name cannot carry the _nostr prefix in a DNS name; skip
      // that record and still try the root TXT record below.
      if (nostrName.length <= MAX_DNS_NAME_BYTES - 2) {
        const nostrAnswer = await queryTxtWithFallback(nostrName, signal);
        if (nostrAnswer.rcode === 0) sawExistingName = true;
        if (nostrAnswer.txt.length > 0) {
          const wildrootText = nostrAnswer.txt.join(' ');
          if (!/^ENS\d+/i.test(wildrootText.trim())) {
            const record = parseWildrootNostrRecord(nostrAnswer.txt);
            if (typeof record === 'string') {
              if (!malformed) malformed = record;
            } else {
              return {
                status: 'success',
                ...meta,
                pubkey: record.pubkey,
                relays: record.relays,
                name: parsed.displayName,
                localPart: parsed.localPart,
                displayName: parsed.displayName,
              };
            }
          }
        }
      }
    }

    const rootAnswer = await queryTxtWithFallback(candidate.lookupName, signal);
    if (rootAnswer.rcode === 0) sawExistingName = true;
    if (rootAnswer.txt.length > 0) {
      const identity = parseRootTxtNostrRecord(rootAnswer.txt, candidate.localPart);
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
    }
  }

  if (!sawExistingName) {
    return { status: 'name-not-found', ...meta, name: parsed.displayName };
  }
  if (malformed) {
    return { status: 'malformed-record', ...meta, name: parsed.displayName, message: malformed };
  }
  return { status: 'no-nostr-field', ...meta, name: parsed.displayName, localPart: parsed.localPart };
}

export async function resolveHandshake(
  identifier: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta('handshake');
  const parsed = parseHandshakeIdentifier(identifier);
  if (!parsed) return { status: 'not-a-decentralized-name', identifier };
  try {
    return await resolveOnNetwork(parsed, signal);
  } catch (err) {
    const code = errorCode(err);
    if (code === 'ABORTED') return { status: 'network-error', ...meta, message: 'aborted' };
    if (code === 'TIMEOUT') return { status: 'timeout', ...meta };
    if (code === 'SERVERS_UNREACHABLE') {
      return {
        status: 'servers-unreachable',
        ...meta,
        message: err instanceof Error ? err.message : 'all DoH endpoints failed',
      };
    }
    if (err instanceof Error && err.name === 'AbortError') return { status: 'timeout', ...meta };
    return {
      status: 'network-error',
      ...meta,
      message: err instanceof Error ? err.message : 'network error',
    };
  }
}
