// Client-side Namecoin (.bit) identifier resolver.
//
// The browser talks directly to Namecoin ElectrumX over WebSocket, so a
// local download of the client needs no serverless function or operator
// server to resolve a .bit name. The serverless function in
// netlify/functions/namecoin-resolve.mjs stays available for hosted
// deployments that prefer server-side TLS, but nothing here calls it.
//
// Identifier shapes accepted (mirrors Amethyst / Dark Wisp semantics):
//   alice@example.bit   → resolves d/example, localPart "alice"
//   _@example.bit       → resolves d/example, localPart "_"
//   example.bit         → resolves d/example, localPart "_"
//   d/example           → resolves d/example, localPart "_"
//   id/alice            → resolves id/alice,  localPart "_"

export type NamecoinResolveOutcome =
  | {
      status: 'success';
      pubkey: string;
      relays: string[];
      name: string;
      localPart: string;
      txid?: string;
      height?: number;
      expiresIn?: number;
    }
  | { status: 'not-a-namecoin-identifier'; identifier: string }
  | { status: 'name-not-found'; name: string }
  | { status: 'name-expired'; name: string }
  | { status: 'no-nostr-field'; name: string; localPart?: string }
  | { status: 'malformed-record'; name: string; message: string }
  | { status: 'servers-unreachable'; message: string }
  | { status: 'timeout' }
  | { status: 'network-error'; message: string };

export interface ParsedNamecoinIdentifier {
  namecoinName: string;
  localPart: string;
  namespace: 'DOMAIN' | 'IDENTITY';
}

interface ExtractedNostrIdentity {
  pubkey: string;
  relays: string[];
  name: string;
  localPart: string;
}

interface NameLookupResult {
  value: string;
  txid: string;
  height: number;
  expiresIn?: number;
}

type JsonObject = Record<string, unknown>;

// Public Namecoin ElectrumX WebSocket endpoints. The first has a public CA
// certificate and works in browsers without a custom trust store. The second
// is the older self-signed operator endpoint and is tried only as fallback on
// devices that trust it.
const ELECTRUMX_WSS_URLS = [
  'wss://electrumx2.testls.space:50014',
  'wss://electrumx.testls.space:50004',
] as const;

// Namecoin script opcodes
const OP_NAME_FIRSTUPDATE = 0x52;
const OP_NAME_UPDATE = 0x53;
const OP_2DROP = 0x6d;
const OP_DROP = 0x75;
const OP_RETURN = 0x6a;
const OP_PUSHDATA1 = 0x4c;
const OP_PUSHDATA2 = 0x4d;

// Namecoin name expiry: 36000 blocks (~250 days)
const NAME_EXPIRE_DEPTH = 36_000;

const HEX_PUBKEY = /^[0-9a-fA-F]{64}$/;

const CONNECT_TIMEOUT_MS = 8_000;
const READ_TIMEOUT_MS = 12_000;
const OVERALL_TIMEOUT_MS = 20_000;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 min

// ── Identifier parsing ─────────────────────────────────────────────────

/** Cheap client-side pre-filter: does this look like a Namecoin name? */
export function looksLikeNamecoinIdentifier(input: string): boolean {
  if (!input || typeof input !== 'string') return false;
  const s = input.trim().toLowerCase().replace(/^nostr:/, '');
  if (!s) return false;
  if (s.endsWith('.bit')) return true;
  if (s.startsWith('d/')) return true;
  if (s.startsWith('id/')) return true;
  const at = s.lastIndexOf('@');
  if (at >= 0 && s.slice(at + 1).endsWith('.bit')) return true;
  return false;
}

/** Human-friendly summary of what kind of name this is. */
export function describeNamecoinIdentifier(input: string): string {
  const s = input.trim().replace(/^nostr:/i, '');
  if (/^d\//i.test(s)) return 'Namecoin domain';
  if (/^id\//i.test(s)) return 'Namecoin identity';
  if (s.includes('@') && /\.bit$/i.test(s)) return 'Namecoin NIP-05';
  if (/\.bit$/i.test(s)) return 'Namecoin domain';
  return 'Namecoin name';
}

/**
 * Parse an identifier into a { namecoinName, localPart, namespace }
 * or return null if it is not a Namecoin shape.
 */
export function parseNamecoinIdentifier(raw: string): ParsedNamecoinIdentifier | null {
  const input = raw.trim().replace(/^nostr:/i, '');
  if (/^d\//i.test(input)) {
    return { namecoinName: input.toLowerCase(), localPart: '_', namespace: 'DOMAIN' };
  }
  if (/^id\//i.test(input)) {
    return { namecoinName: input.toLowerCase(), localPart: '_', namespace: 'IDENTITY' };
  }
  if (input.includes('@') && /\.bit$/i.test(input)) {
    const at = input.lastIndexOf('@');
    const local = input.slice(0, at).toLowerCase() || '_';
    const domain = input.slice(at + 1).toLowerCase().replace(/\.bit$/, '');
    if (!domain) return null;
    return { namecoinName: `d/${domain}`, localPart: local, namespace: 'DOMAIN' };
  }
  if (/\.bit$/i.test(input)) {
    const domain = input.toLowerCase().replace(/\.bit$/, '');
    if (!domain) return null;
    return { namecoinName: `d/${domain}`, localPart: '_', namespace: 'DOMAIN' };
  }
  return null;
}

// ── Script construction and parsing ────────────────────────────────────

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function pushData(data: Uint8Array): Uint8Array {
  const len = data.length;
  if (len < 0x4c) {
    return concatBytes([new Uint8Array([len]), data]);
  }
  if (len <= 0xff) {
    return concatBytes([new Uint8Array([OP_PUSHDATA1, len]), data]);
  }
  return concatBytes([
    new Uint8Array([OP_PUSHDATA2, len & 0xff, (len >> 8) & 0xff]),
    data,
  ]);
}

/**
 * Canonical Namecoin name-index script, mirroring `build_name_index_script`
 * in the Namecoin ElectrumX fork:
 *   OP_NAME_UPDATE <push(name)> <push("")> OP_2DROP OP_DROP OP_RETURN
 */
export function buildNameIndexScript(name: string): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  return concatBytes([
    new Uint8Array([OP_NAME_UPDATE]),
    pushData(nameBytes),
    pushData(new Uint8Array(0)),
    new Uint8Array([OP_2DROP, OP_DROP, OP_RETURN]),
  ]);
}

/** Electrum scripthash: SHA-256(script), byte-reversed, hex. */
export async function electrumScriptHash(script: Uint8Array): Promise<string> {
  const input = new Uint8Array(script);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return Array.from(digest)
    .reverse()
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function readPushData(script: Uint8Array, start: number): { data: Uint8Array; next: number } | null {
  if (start >= script.length) return null;
  const op = script[start];
  if (op === 0) return { data: new Uint8Array(0), next: start + 1 };
  if (op < 0x4c) {
    const end = start + 1 + op;
    if (end > script.length) return null;
    return { data: script.slice(start + 1, end), next: end };
  }
  if (op === OP_PUSHDATA1) {
    if (start + 2 > script.length) return null;
    const len = script[start + 1];
    const end = start + 2 + len;
    if (end > script.length) return null;
    return { data: script.slice(start + 2, end), next: end };
  }
  if (op === OP_PUSHDATA2) {
    if (start + 3 > script.length) return null;
    const len = script[start + 1] | (script[start + 2] << 8);
    const end = start + 3 + len;
    if (end > script.length) return null;
    return { data: script.slice(start + 3, end), next: end };
  }
  return null;
}

function asciiBytes(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

export function parseNameScript(scriptBytes: Uint8Array): { name: string; value: string } | null {
  if (!scriptBytes.length) return null;
  const op = scriptBytes[0];
  if (op !== OP_NAME_UPDATE && op !== OP_NAME_FIRSTUPDATE) return null;
  let pos = 1;
  const first = readPushData(scriptBytes, pos);
  if (!first) return null;
  pos = first.next;
  let valueSlot;
  if (op === OP_NAME_FIRSTUPDATE) {
    // <rand> push between name and value
    const rand = readPushData(scriptBytes, pos);
    if (!rand) return null;
    pos = rand.next;
    valueSlot = readPushData(scriptBytes, pos);
  } else {
    valueSlot = readPushData(scriptBytes, pos);
  }
  if (!valueSlot) return null;
  return {
    name: asciiBytes(first.data),
    value: new TextDecoder().decode(valueSlot.data),
  };
}

export interface NamecoinTransaction {
  vout?: Array<{ scriptPubKey?: { hex?: string } }>;
}

export function parseNameFromTx(
  identifier: string,
  tx: unknown,
): { name: string; value: string } | null {
  if (!tx || typeof tx !== 'object') return null;
  const vouts = (tx as NamecoinTransaction).vout;
  if (!Array.isArray(vouts)) return null;
  for (const vout of vouts) {
    const hex = vout?.scriptPubKey?.hex;
    if (!hex) continue;
    if (!hex.startsWith('53') && !hex.startsWith('52')) continue;
    const bytes = hexToBytes(hex);
    if (!bytes) continue;
    const parsed = parseNameScript(bytes);
    if (parsed && parsed.name === identifier) return parsed;
  }
  return null;
}

// ── Value → nostr identity ─────────────────────────────────────────────

function isJsonObject(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isValidPubkey(s: unknown): s is string {
  return typeof s === 'string' && HEX_PUBKEY.test(s);
}

function extractRelays(nostrObj: JsonObject, pubkey: string): string[] {
  const map = nostrObj.relays;
  if (!map || typeof map !== 'object') return [];
  if (Array.isArray(map)) {
    return map.filter((x): x is string => typeof x === 'string');
  }
  if (!isJsonObject(map)) return [];
  const arr = map[pubkey.toLowerCase()] ?? map[pubkey];
  return Array.isArray(arr)
    ? arr.filter((x): x is string => typeof x === 'string')
    : [];
}

function extractFromDomain(value: JsonObject, parsed: ParsedNamecoinIdentifier): ExtractedNostrIdentity | null {
  const nostr = value.nostr;
  if (nostr === undefined) return null;

  // Simple-string form: only resolves root.
  if (typeof nostr === 'string') {
    if (parsed.localPart === '_' && isValidPubkey(nostr)) {
      return { pubkey: nostr.toLowerCase(), relays: [], name: parsed.namecoinName, localPart: '_' };
    }
    return null;
  }

  if (isJsonObject(nostr)) {
    // NIP-05-like extended form: { "names": {...}, "relays": {...} }
    const names = nostr.names;
    if (isJsonObject(names)) {
      const exact = names[parsed.localPart];
      if (isValidPubkey(exact)) {
        return {
          pubkey: exact.toLowerCase(),
          relays: extractRelays(nostr, exact),
          name: parsed.namecoinName,
          localPart: parsed.localPart,
        };
      }
      // Non-root requests never fall back to the root operator's identity,
      // so alice@example.bit only resolves when alice is published.
      if (parsed.localPart !== '_') return null;
    }

    // Single-identity form: { "pubkey": "hex", "relays": [...] }
    if (parsed.localPart === '_') {
      const pubkey = nostr.pubkey;
      if (isValidPubkey(pubkey)) {
        const relays = Array.isArray(nostr.relays)
          ? nostr.relays.filter((x): x is string => typeof x === 'string')
          : [];
        return { pubkey: pubkey.toLowerCase(), relays, name: parsed.namecoinName, localPart: '_' };
      }
    }
  }
  return null;
}

function extractFromIdentity(value: JsonObject, parsed: ParsedNamecoinIdentifier): ExtractedNostrIdentity | null {
  const nostr = value.nostr;
  if (nostr === undefined) return null;

  if (typeof nostr === 'string' && isValidPubkey(nostr)) {
    return { pubkey: nostr.toLowerCase(), relays: [], name: parsed.namecoinName, localPart: '_' };
  }

  if (isJsonObject(nostr)) {
    if (isValidPubkey(nostr.pubkey)) {
      const relays = Array.isArray(nostr.relays)
        ? nostr.relays.filter((x): x is string => typeof x === 'string')
        : [];
      return { pubkey: nostr.pubkey.toLowerCase(), relays, name: parsed.namecoinName, localPart: '_' };
    }
    const names = nostr.names;
    if (isJsonObject(names)) {
      const root = names['_'];
      if (isValidPubkey(root)) {
        return {
          pubkey: root.toLowerCase(),
          relays: extractRelays(nostr, root),
          name: parsed.namecoinName,
          localPart: '_',
        };
      }
    }
  }
  return null;
}

export function extractNostrIdentity(
  value: unknown,
  parsed: ParsedNamecoinIdentifier,
): ExtractedNostrIdentity | null {
  if (!isJsonObject(value)) return null;
  return parsed.namespace === 'DOMAIN'
    ? extractFromDomain(value, parsed)
    : extractFromIdentity(value, parsed);
}

// ── ElectrumX WebSocket client ─────────────────────────────────────────

type CodedError = Error & { code: string };

function codedError(code: string, message: string): CodedError {
  const err = new Error(message) as CodedError;
  err.code = code;
  return err;
}

function errorCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

class ElectrumSocket {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (event: MessageEvent) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!isJsonObject(parsed) || typeof parsed.id !== 'number') return;
      const waiter = this.pending.get(parsed.id);
      if (!waiter) return;
      this.pending.delete(parsed.id);
      clearTimeout(waiter.timer);
      if (parsed.error) {
        waiter.reject(new Error(JSON.stringify(parsed.error)));
      } else {
        waiter.resolve(parsed.result);
      }
    };
    ws.onclose = () => this.failAll('socket closed');
    ws.onerror = () => this.failAll('socket error');
  }

  static connect(url: string, timeoutMs: number, signal?: AbortSignal): Promise<ElectrumSocket> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      if (signal?.aborted) {
        reject(codedError('ABORTED', 'aborted'));
        return;
      }
      try {
        ws = new WebSocket(url);
      } catch (e) {
        reject(e instanceof Error ? e : new Error('connection failed'));
        return;
      }
      const onAbort = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          try { ws.close(); } catch { /* ignore */ }
          reject(codedError('ABORTED', 'aborted'));
        } else {
          try { ws.close(); } catch { /* ignore */ }
        }
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error(`connect timeout ${url}`));
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) {
          try { ws.close(); } catch { /* ignore */ }
          reject(codedError('ABORTED', 'aborted'));
          return;
        }
        resolve(new ElectrumSocket(ws));
      };
      ws.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(new Error(`connection failed ${url}`));
      };
      ws.onclose = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(new Error(`connection closed ${url}`));
      };
    });
  }

  call(
    method: string,
    params: unknown[],
    timeoutMs = READ_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(codedError('ABORTED', 'aborted'));
        return;
      }
      if (this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('not connected'));
        return;
      }
      const id = this.nextId++;
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const settleResolve = (value: unknown) => {
        if (done) return;
        done = true;
        cleanup();
        resolve(value);
      };
      const settleReject = (err: Error) => {
        if (done) return;
        done = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => {
        if (done) return;
        this.pending.delete(id);
        settleReject(codedError('ABORTED', 'aborted'));
      };
      timer = setTimeout(() => {
        if (done) return;
        this.pending.delete(id);
        settleReject(new Error(`timeout ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: settleResolve, reject: settleReject, timer });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch (e) {
        this.pending.delete(id);
        settleReject(e instanceof Error ? e : new Error('send failed'));
      }
    });
  }

  private failAll(reason: string): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
    }
    this.pending.clear();
  }

  close(): void {
    this.failAll('socket closed');
    this.ws.onmessage = null;
    this.ws.onclose = null;
    this.ws.onerror = null;
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function nameShowOnServer(
  identifier: string,
  url: string,
  signal?: AbortSignal,
): Promise<NameLookupResult> {
  const socket = await ElectrumSocket.connect(url, CONNECT_TIMEOUT_MS, signal);
  if (signal?.aborted) {
    socket.close();
    throw codedError('ABORTED', 'aborted');
  }
  try {
    await socket.call('server.version', ['bchnostr-nmc/0.2', '1.4'], READ_TIMEOUT_MS, signal);
    const script = buildNameIndexScript(identifier);
    const scriptHash = await electrumScriptHash(script);

    const history = await socket.call('blockchain.scripthash.get_history', [scriptHash], READ_TIMEOUT_MS, signal);
    if (!Array.isArray(history) || history.length === 0) {
      throw codedError('NAME_NOT_FOUND', 'NAME_NOT_FOUND');
    }
    const latest = history[history.length - 1];
    if (!isJsonObject(latest) || typeof latest.tx_hash !== 'string') {
      throw codedError('NAME_NOT_FOUND', 'NAME_NOT_FOUND');
    }
    const txHash = latest.tx_hash;
    const height = typeof latest.height === 'number' ? latest.height : 0;

    const head = await socket.call('blockchain.headers.subscribe', [], READ_TIMEOUT_MS, signal);
    const currentHeight = isJsonObject(head) && typeof head.height === 'number'
      ? head.height
      : undefined;
    if (currentHeight !== undefined && height > 0 &&
        currentHeight - height >= NAME_EXPIRE_DEPTH) {
      throw codedError('NAME_EXPIRED', 'NAME_EXPIRED');
    }

    const tx = await socket.call('blockchain.transaction.get', [txHash, true], READ_TIMEOUT_MS, signal);
    const parsed = parseNameFromTx(identifier, tx);
    if (!parsed) {
      throw codedError('NAME_NOT_FOUND', 'NAME_NOT_FOUND');
    }
    const expiresIn = currentHeight !== undefined && height > 0
      ? NAME_EXPIRE_DEPTH - (currentHeight - height)
      : undefined;
    return { value: parsed.value, txid: txHash, height, expiresIn };
  } finally {
    socket.close();
  }
}

async function nameShowWithFallback(
  identifier: string,
  signal?: AbortSignal,
): Promise<NameLookupResult> {
  let lastError: Error | null = null;
  let sawNotFound = false;
  for (const url of ELECTRUMX_WSS_URLS) {
    if (signal?.aborted) throw codedError('ABORTED', 'aborted');
    try {
      return await nameShowOnServer(identifier, url, signal);
    } catch (e) {
      const code = errorCode(e);
      if (code === 'ABORTED') throw e;
      if (code === 'NAME_EXPIRED') throw e;
      if (code === 'NAME_NOT_FOUND') {
        sawNotFound = true;
        continue;
      }
      lastError = e instanceof Error ? e : new Error(String(e));
    }
  }
  if (signal?.aborted) throw codedError('ABORTED', 'aborted');
  if (sawNotFound) throw codedError('NAME_NOT_FOUND', 'NAME_NOT_FOUND');
  throw codedError(
    'SERVERS_UNREACHABLE',
    `all servers unreachable${lastError ? `: ${lastError.message}` : ''}`,
  );
}

async function resolveNamecoinUncached(
  identifier: string,
  signal?: AbortSignal,
): Promise<NamecoinResolveOutcome> {
  const parsed = parseNamecoinIdentifier(identifier);
  if (!parsed) {
    return { status: 'not-a-namecoin-identifier', identifier };
  }

  let nameResult: NameLookupResult;
  try {
    nameResult = await Promise.race([
      nameShowWithFallback(parsed.namecoinName, signal),
      new Promise<never>((_, reject) => setTimeout(() => {
        reject(codedError('TIMEOUT', 'overall timeout'));
      }, OVERALL_TIMEOUT_MS)),
    ]);
  } catch (e) {
    const code = errorCode(e);
    if (code === 'ABORTED') return { status: 'network-error', message: 'aborted' };
    if (code === 'NAME_NOT_FOUND') return { status: 'name-not-found', name: parsed.namecoinName };
    if (code === 'NAME_EXPIRED') return { status: 'name-expired', name: parsed.namecoinName };
    if (code === 'TIMEOUT') return { status: 'timeout' };
    const message = e instanceof Error ? e.message : 'lookup failed';
    return { status: 'servers-unreachable', message };
  }
  if (signal?.aborted) return { status: 'network-error', message: 'aborted' };

  let valueJson: unknown;
  try {
    valueJson = JSON.parse(nameResult.value);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'unparseable JSON';
    return {
      status: 'malformed-record',
      name: parsed.namecoinName,
      message: `unparseable JSON: ${message}`,
    };
  }
  if (!isJsonObject(valueJson)) {
    return {
      status: 'malformed-record',
      name: parsed.namecoinName,
      message: 'top-level value is not a JSON object',
    };
  }

  const extracted = extractNostrIdentity(valueJson, parsed);
  if (!extracted) {
    return {
      status: 'no-nostr-field',
      name: parsed.namecoinName,
      localPart: parsed.localPart,
    };
  }

  return {
    status: 'success',
    pubkey: extracted.pubkey,
    relays: extracted.relays,
    name: extracted.name,
    localPart: extracted.localPart,
    txid: nameResult.txid,
    height: nameResult.height,
    expiresIn: nameResult.expiresIn,
  };
}

// ── Public resolver with cache and in-flight coalescing ────────────────

interface NamecoinInflightEntry {
  promise: Promise<NamecoinResolveOutcome>;
  controller: AbortController;
  waiters: number;
}
const inflight = new Map<string, NamecoinInflightEntry>();
const cache = new Map<string, { at: number; result: NamecoinResolveOutcome }>();
const MAX_NAME_CACHE_ENTRIES = 200;

function shouldCacheNamecoin(result: NamecoinResolveOutcome): boolean {
  return result.status === 'success'
    || result.status === 'name-not-found'
    || result.status === 'name-expired'
    || result.status === 'no-nostr-field';
}

function cacheNamecoin(key: string, result: NamecoinResolveOutcome): void {
  if (!shouldCacheNamecoin(result)) return;
  const now = Date.now();
  for (const [existingKey, entry] of cache) {
    if (now - entry.at >= CACHE_TTL_MS) cache.delete(existingKey);
  }
  cache.set(key, { at: now, result });
  while (cache.size > MAX_NAME_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function normalize(identifier: string): string {
  return identifier.trim().toLowerCase().replace(/^nostr:/, '');
}

/**
 * Resolve a Namecoin identifier to a Nostr identity. Uses the in-browser
 * ElectrumX WebSocket resolver and caches a successful lookup for 5 minutes.
 */
export async function resolveNamecoin(
  identifier: string,
  signal?: AbortSignal,
): Promise<NamecoinResolveOutcome> {
  if (!looksLikeNamecoinIdentifier(identifier)) {
    return { status: 'not-a-namecoin-identifier', identifier };
  }
  if (signal?.aborted) {
    return { status: 'network-error', message: 'aborted' };
  }
  const key = normalize(identifier);

  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.result;
  if (cached) cache.delete(key);

  let entry = inflight.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: NamecoinInflightEntry = {
      controller,
      waiters: 0,
      promise: Promise.resolve({ status: 'not-a-namecoin-identifier', identifier }),
    };
    created.promise = (async () => {
      try {
        const result = await resolveNamecoinUncached(identifier, controller.signal);
        if (!controller.signal.aborted) cacheNamecoin(key, result);
        return result;
      } catch (e) {
        return {
          status: 'network-error' as const,
          message: e instanceof Error ? e.message : 'lookup failed',
        };
      } finally {
        if (inflight.get(key) === created) inflight.delete(key);
      }
    })();
    entry = created;
    inflight.set(key, created);
  }
  const activeEntry = entry;
  activeEntry.waiters += 1;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: NamecoinResolveOutcome) => {
      if (settled) return;
      settled = true;
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => {
      if (activeEntry.waiters <= 1) {
        activeEntry.controller.abort();
        if (inflight.get(key) === activeEntry) inflight.delete(key);
      }
      finish({ status: 'network-error', message: 'aborted' });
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
