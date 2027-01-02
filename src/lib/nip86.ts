// NIP-86: Relay Management API client (HTTP JSON-RPC with NIP-98 auth).

import { finalizeEvent, getEventHash, verifyEvent, type Event, type UnsignedEvent } from 'nostr-tools';
import { isRelayAllowed } from './relayPolicy';

export const NIP86_AUTH_KIND = 27235;
export const NIP86_CONTENT_TYPE = 'application/nostr+json+rpc';

export interface Nip86Signer {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEvent & { id?: string }): Promise<Event>;
}

export interface Nip86Response {
  result?: unknown;
  error?: string;
}

export interface Nip86PubkeyEntry {
  pubkey: string;
  reason?: string;
}

export interface Nip86EventEntry {
  id: string;
  reason?: string;
}

export interface Nip86IpEntry {
  ip: string;
  reason?: string;
}

const HEX64_RE = /^[0-9a-f]{64}$/i;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function nip86HttpUrl(relayUrl: string): string {
  const raw = relayUrl.trim();
  if (!isRelayAllowed(raw)) throw new Error('Relay is blocked by policy');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Invalid relay URL');
  }
  if (parsed.protocol === 'wss:') parsed.protocol = 'https:';
  else if (parsed.protocol === 'ws:') parsed.protocol = 'http:';
  else throw new Error('Relay URL must use ws:// or wss://');
  if (!parsed.hostname) throw new Error('Relay URL has no host');
  return parsed.toString();
}

export async function sha256Hex(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('WebCrypto is unavailable for NIP-86 request signing');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(digest));
}

export function buildNip86Body(method: string, params: unknown[]): string {
  const clean = method.trim();
  if (!/^[a-z][a-z0-9_]*$/i.test(clean)) throw new Error('Invalid NIP-86 method name');
  if (!Array.isArray(params)) throw new Error('NIP-86 params must be an array');
  return JSON.stringify({ method: clean, params });
}

/** Sign a NIP-98 HTTP auth event for a NIP-86 POST with required payload hash. */
export async function createNip86AuthHeader(
  relayUrl: string,
  body: string,
  signer: Nip86Signer,
): Promise<string> {
  const url = nip86HttpUrl(relayUrl);
  if (!/^https:\/\//i.test(url)) {
    // http is only valid for local test relays; browsers block it on public sites.
    if (!/^http:\/\/(localhost|127\.0\.0\.1|lvh\.me)(?::\d+)?/i.test(url)) {
      throw new Error('NIP-86 requires https');
    }
  }
  const payload = await sha256Hex(body);
  const pubkey = (await signer.getPublicKey()).toLowerCase();
  const unsigned: UnsignedEvent = {
    kind: NIP86_AUTH_KIND,
    pubkey,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['u', url],
      ['method', 'POST'],
      ['payload', payload],
    ],
    content: '',
  };
  const signed = await signer.signEvent({ ...unsigned, id: getEventHash(unsigned) });
  if (!signed || !verifyEvent(signed)) throw new Error('Signer returned an invalid NIP-98 auth event');
  const encoded = bytesToBase64(new TextEncoder().encode(JSON.stringify(signed)));
  return `Nostr ${encoded}`;
}

/** Execute one NIP-86 JSON-RPC method on a relay. */
export async function nip86Rpc(
  relayUrl: string,
  method: string,
  params: unknown[],
  signer: Nip86Signer,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const url = nip86HttpUrl(relayUrl);
  const body = buildNip86Body(method, params);
  const authorization = await createNip86AuthHeader(relayUrl, body, signer);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': NIP86_CONTENT_TYPE,
        Accept: NIP86_CONTENT_TYPE,
        Authorization: authorization,
      },
      body,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`NIP-86 request failed: ${message}`, { cause: error });
  }
  if (response.status === 401) throw new Error('NIP-86 authorization failed (HTTP 401)');
  if (!response.ok) throw new Error(`NIP-86 request failed (HTTP ${response.status})`);
  let parsed: Nip86Response;
  try {
    parsed = await response.json() as Nip86Response;
  } catch {
    throw new Error('NIP-86 response is not valid JSON');
  }
  if (typeof parsed?.error === 'string' && parsed.error) throw new Error(parsed.error);
  return parsed?.result;
}

export function parseNip86Methods(result: unknown): string[] {
  if (!Array.isArray(result)) return [];
  return result.filter((item): item is string => typeof item === 'string').map((s) => s.trim()).filter(Boolean);
}

export function parseNip86PubkeyEntries(result: unknown): Nip86PubkeyEntry[] {
  if (!Array.isArray(result)) return [];
  const out: Nip86PubkeyEntry[] = [];
  for (const item of result) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.pubkey !== 'string' || !HEX64_RE.test(record.pubkey)) continue;
    out.push({
      pubkey: record.pubkey.toLowerCase(),
      ...(typeof record.reason === 'string' && record.reason ? { reason: record.reason } : {}),
    });
  }
  return out;
}

export function parseNip86EventEntries(result: unknown): Nip86EventEntry[] {
  if (!Array.isArray(result)) return [];
  const out: Nip86EventEntry[] = [];
  for (const item of result) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || !HEX64_RE.test(record.id)) continue;
    out.push({
      id: record.id.toLowerCase(),
      ...(typeof record.reason === 'string' && record.reason ? { reason: record.reason } : {}),
    });
  }
  return out;
}

export function parseNip86IpEntries(result: unknown): Nip86IpEntry[] {
  if (!Array.isArray(result)) return [];
  const out: Nip86IpEntry[] = [];
  for (const item of result) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.ip !== 'string' || !record.ip.trim()) continue;
    out.push({
      ip: record.ip.trim(),
      ...(typeof record.reason === 'string' && record.reason ? { reason: record.reason } : {}),
    });
  }
  return out;
}

export function parseNip86Kinds(result: unknown): number[] {
  if (!Array.isArray(result)) return [];
  return result.filter((item): item is number =>
    typeof item === 'number' && Number.isInteger(item) && item >= 0);
}

export function parseNip86Claims(result: unknown): string[] {
  if (!Array.isArray(result)) return [];
  return result.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

/** Local test helper: sign a NIP-98 auth event for a NIP-86 body with a raw key. */
export function signNip86AuthWithKey(
  relayUrl: string,
  body: string,
  secretKey: Uint8Array,
  payloadHash: string,
): Event {
  const url = nip86HttpUrl(relayUrl);
  return finalizeEvent({
    kind: NIP86_AUTH_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['u', url],
      ['method', 'POST'],
      ['payload', payloadHash],
    ],
    content: '',
  }, secretKey);
}
