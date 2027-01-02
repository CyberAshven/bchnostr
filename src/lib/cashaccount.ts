// CashAccounts v2 Nostr binding validation, resolver verification and
// same-owner local account migration.
//
// A CashAccount v2 identity is anchored by its Identity NFT category and BCH
// network. The category stays the same when the Nostr binding rotates or the
// account is transferred. The current binding is verified against a trusted
// resolver before the dapp accepts it.
//
// Local migration is only safe when the CashAccount spend key (the owner key)
// is unchanged. In that case local BCHNostr data stored under the previous
// Nostr pubkey is copied to the new pubkey so settings, profile cache, follows
// cache, bookmarks and the local tip wallet survive a Nostr key rotation. A
// transfer changes the owner spend key and copies nothing. Identity-specific
// cryptographic state such as MLS group state, NIP-4E keys and business keys
// is never copied.

export const NOSTR_CASHACCOUNT_EXTENSION = 'nostr_cashaccount';
export const CASHACCOUNT_MAX_ROTATION = 0x7fffffff;
export const CASHACCOUNT_REGISTRY_KEY = 'bchnostr:cashaccount-accounts';
export const CASHACCOUNT_RESOLVER_URL_KEY = 'bchnostr:cashaccount-resolver-url';
export const CASHACCOUNT_MIGRATION_NOTICE_KEY = 'bchnostr:cashaccount-migration-notice';
// Limits for resolver responses, which come from a remote server.
export const CASHACCOUNT_MAX_RESPONSE_BYTES = 512 * 1024;
export const CASHACCOUNT_MAX_HISTORY = 256;
export const CASHACCOUNT_MAX_ACCOUNTS = 64;

const HEX64 = /^[0-9a-f]{64}$/;
const NETWORK_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export interface CashAccountStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
}

export interface CashAccountExtension {
  network: string;
  category: string;
  rotation: number;
  pubkey: string;
}

export interface CashAccountRetiredBinding {
  pubkey: string;
  rotation: number | null;
  spend: string | null;
  txid: string | null;
  status: string | null;
}

export interface CashAccountBinding extends CashAccountExtension {
  identifier: string | null;
  txid: string | null;
  spend: string | null;
  retiredBindings: CashAccountRetiredBinding[];
}

export type StoredCashAccountSession = CashAccountBinding;

export type CashAccountMigrationOutcome = 'new' | 'same' | 'rotated' | 'transfer';

export interface CashAccountMigrationRecord {
  at: number;
  outcome: CashAccountMigrationOutcome;
  fromPubkey: string | null;
  fromRotation: number | null;
  toPubkey: string;
  copiedKeys: number;
}

export interface CashAccountRecord extends StoredCashAccountSession {
  updatedAt: number;
  migrations: CashAccountMigrationRecord[];
}

export interface CashAccountMigrationNotice {
  network: string;
  category: string;
  identifier: string | null;
  fromPubkey: string;
  toPubkey: string;
  copiedKeys: number;
  at: number;
}

export interface CashAccountMigrationResult {
  outcome: CashAccountMigrationOutcome;
  fromPubkey: string | null;
  toPubkey: string;
  copiedKeys: string[];
  notice: CashAccountMigrationNotice | null;
}

export type CashAccountVerificationErrorCode =
  | 'not_configured'
  | 'resolver_unavailable'
  | 'invalid_response'
  | 'not_found'
  | 'not_confirmed'
  | 'binding_changed';

export class CashAccountVerificationError extends Error {
  readonly code: CashAccountVerificationErrorCode;

  constructor(message: string, code: CashAccountVerificationErrorCode) {
    super(message);
    this.name = 'CashAccountVerificationError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizedHex64(value: unknown, rejectAllZero = true): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.toLowerCase();
  if (!HEX64.test(normalized)) return null;
  if (rejectAllZero && /^0+$/.test(normalized)) return null;
  return normalized;
}

function normalizedSpend(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.toLowerCase();
  if (!/^[0-9a-f]{2,130}$/.test(normalized)) return null;
  return normalized;
}

function normalizedString(value: unknown, maxLength = 256): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

function normalizedRotation(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < 0 || value > CASHACCOUNT_MAX_ROTATION) return null;
  return value;
}

/** Validate a wallet_ready nostr_cashaccount advertisement. */
export function parseCashAccountExtension(raw: unknown): CashAccountExtension | null {
  if (!isRecord(raw)) return null;
  if (Object.prototype.hasOwnProperty.call(raw, 'path')) return null;
  if (typeof raw.network !== 'string') return null;
  const network = raw.network.toLowerCase();
  if (!NETWORK_PATTERN.test(network)) return null;
  const category = normalizedHex64(raw.category);
  if (!category) return null;
  const rotation = normalizedRotation(raw.rotation);
  if (rotation === null) return null;
  const pubkey = normalizedHex64(raw.pubkey);
  if (!pubkey) return null;
  return { network, category, rotation, pubkey };
}

/** Validate stored CashAccount session metadata and require the pubkey to match. */
export function parseStoredCashAccountSession(
  raw: unknown,
  pubkey: string,
): StoredCashAccountSession | null {
  const parsed = parseCashAccountExtension(raw);
  if (!parsed || parsed.pubkey !== pubkey.toLowerCase()) return null;
  if (!isRecord(raw)) return null;
  return {
    ...parsed,
    identifier: normalizedString(raw.identifier) ?? null,
    txid: normalizedHex64(raw.txid, false),
    spend: normalizedSpend(raw.spend),
    retiredBindings: parseRetiredBindings(raw.retiredBindings, parsed.pubkey, parsed.rotation),
  };
}

function parseRetiredBinding(raw: unknown): CashAccountRetiredBinding | null {
  if (!isRecord(raw)) return null;
  const pubkey = normalizedHex64(raw.pubkey);
  if (!pubkey) return null;
  return {
    pubkey,
    rotation: normalizedRotation(raw.rotation),
    spend: normalizedSpend(raw.spend),
    txid: normalizedHex64(raw.txid, false),
    status: normalizedString(raw.status, 32),
  };
}

function parseRetiredBindings(
  raw: unknown,
  currentPubkey: string,
  currentRotation: number,
): CashAccountRetiredBinding[] {
  if (!Array.isArray(raw)) return [];
  const out: CashAccountRetiredBinding[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(-CASHACCOUNT_MAX_HISTORY)) {
    const binding = parseRetiredBinding(item);
    if (!binding) continue;
    if (binding.pubkey === currentPubkey && binding.rotation === currentRotation) continue;
    const key = `${binding.pubkey}:${binding.rotation ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(binding);
  }
  return out;
}

function parseHistoryBindings(
  history: unknown,
  currentPubkey: string,
  currentRotation: number,
): CashAccountRetiredBinding[] {
  if (!Array.isArray(history)) return [];
  const out: CashAccountRetiredBinding[] = [];
  const seen = new Set<string>();
  for (const entry of history.slice(-CASHACCOUNT_MAX_HISTORY)) {
    if (!isRecord(entry)) continue;
    const nostr = normalizedHex64(entry.nostr);
    if (!nostr) continue;
    if (nostr === currentPubkey && entry.rotation === currentRotation) continue;
    const binding: CashAccountRetiredBinding = {
      pubkey: nostr,
      rotation: normalizedRotation(entry.rotation),
      spend: normalizedSpend(entry.spend),
      txid: normalizedHex64(entry.txid, false),
      status: normalizedString(entry.status, 32),
    };
    const key = `${binding.pubkey}:${binding.rotation ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(binding);
  }
  return out;
}

/** Normalize and validate a resolver base URL. HTTPS is required except for loopback development. */
export function sanitizeResolverUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.username || url.password || url.search || url.hash) return null;
    const loopback = url.hostname === 'localhost'
      || url.hostname === '127.0.0.1'
      || url.hostname === '[::1]'
      || url.hostname === '::1';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** Read the CashAccount resolver URL from user storage or the build environment. */
export function getCashAccountResolverUrl(storage?: CashAccountStorage): string | null {
  if (storage) {
    try {
      const stored = sanitizeResolverUrl(storage.getItem(CASHACCOUNT_RESOLVER_URL_KEY));
      if (stored) return stored;
    } catch { /* ignore storage */ }
  }
  if (typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, unknown> }).env) {
    return sanitizeResolverUrl((import.meta as { env?: Record<string, unknown> }).env?.VITE_CASHACCOUNT_RESOLVER_URL);
  }
  return null;
}

export function setCashAccountResolverUrl(storage: CashAccountStorage, value: string): string | null {
  const clean = sanitizeResolverUrl(value);
  if (!clean) return null;
  try { storage.setItem(CASHACCOUNT_RESOLVER_URL_KEY, clean); } catch { /* ignore storage */ }
  return clean;
}

export function clearCashAccountResolverUrl(storage: CashAccountStorage): void {
  try { storage.removeItem(CASHACCOUNT_RESOLVER_URL_KEY); } catch { /* ignore storage */ }
}

function parseResolvedAccount(
  binding: CashAccountExtension,
  account: Record<string, unknown>,
): CashAccountBinding {
  return {
    ...binding,
    identifier: normalizedString(account.identifier)
      ?? normalizedString(account.name)
      ?? null,
    txid: normalizedHex64(account.txid, false),
    spend: normalizedSpend(account.spend),
    retiredBindings: parseHistoryBindings(account.history, binding.pubkey, binding.rotation),
  };
}

function recordMatchesBinding(
  record: Record<string, unknown>,
  binding: CashAccountExtension,
): boolean {
  return typeof record.network === 'string'
    && record.network.toLowerCase() === binding.network
    && typeof record.category === 'string'
    && record.category.toLowerCase() === binding.category
    && typeof record.nostr === 'string'
    && record.nostr.toLowerCase() === binding.pubkey
    && record.rotation === binding.rotation;
}

export interface FetchCashAccountOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('response too large');
  const stream = response.body as ReadableStream<Uint8Array> | null | undefined;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new Error('response too large');
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  if (typeof response.text === 'function') {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error('response too large');
    return JSON.parse(text);
  }
  return response.json();
}

interface ResolverRecords {
  accounts: Record<string, unknown>[];
  pending: Record<string, unknown>[];
}

/** Fetch `/resolve?id=<category>` with a timeout and a response size limit. */
async function fetchResolverRecords(
  category: string,
  resolverUrl: string,
  options: FetchCashAccountOptions,
): Promise<ResolverRecords> {
  const base = sanitizeResolverUrl(resolverUrl);
  if (!base) {
    throw new CashAccountVerificationError(
      'CashAccount verification is not configured. Set a trusted CashAccounts v2 resolver URL before signing in with a CashAccount-bound key.',
      'not_configured',
    );
  }
  const fetchImpl = options.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!fetchImpl) {
    throw new CashAccountVerificationError(
      'CashAccount verification is unavailable in this environment.',
      'resolver_unavailable',
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  try {
    let response: Response;
    try {
      response = await fetchImpl(`${base}/resolve?id=${encodeURIComponent(category)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch {
      throw new CashAccountVerificationError(
        'Could not reach the CashAccount resolver to verify this CashAccount-bound key.',
        'resolver_unavailable',
      );
    }
    if (!response.ok) {
      throw new CashAccountVerificationError(
        `The CashAccount resolver could not verify this binding (HTTP ${response.status}).`,
        'resolver_unavailable',
      );
    }
    let body: unknown;
    try {
      body = await readBoundedBody(response, CASHACCOUNT_MAX_RESPONSE_BYTES);
    } catch {
      throw new CashAccountVerificationError(
        'The CashAccount resolver returned an invalid response.',
        'invalid_response',
      );
    }
    if (!isRecord(body)) {
      throw new CashAccountVerificationError(
        'The CashAccount resolver returned an invalid response.',
        'invalid_response',
      );
    }
    return {
      accounts: Array.isArray(body.accounts)
        ? body.accounts.slice(0, CASHACCOUNT_MAX_ACCOUNTS).filter(isRecord)
        : [],
      pending: Array.isArray(body.pending)
        ? body.pending.slice(0, CASHACCOUNT_MAX_ACCOUNTS).filter(isRecord)
        : [],
    };
  } finally {
    clearTimeout(timer);
  }
}

/** A resolved CashAccount with its chronological Nostr binding history. */
export interface CashAccountState {
  network: string;
  category: string;
  status: string;
  identifier: string | null;
  spend: string | null;
  nostr: string | null;
  rotation: number | null;
  /** Oldest first, including the current binding when it has a Nostr key. */
  bindings: CashAccountRetiredBinding[];
}

function parseAccountState(account: Record<string, unknown>): CashAccountState | null {
  const network = typeof account.network === 'string' ? account.network.toLowerCase() : '';
  const category = normalizedHex64(account.category);
  const status = normalizedString(account.status, 32);
  if (!NETWORK_PATTERN.test(network) || !category || !status) return null;
  const bindings: CashAccountRetiredBinding[] = [];
  if (Array.isArray(account.history)) {
    for (const entry of account.history.slice(-CASHACCOUNT_MAX_HISTORY)) {
      if (!isRecord(entry)) continue;
      const pubkey = normalizedHex64(entry.nostr);
      if (!pubkey) continue;
      bindings.push({
        pubkey,
        rotation: normalizedRotation(entry.rotation),
        spend: normalizedSpend(entry.spend),
        txid: normalizedHex64(entry.txid, false),
        status: normalizedString(entry.status, 32),
      });
    }
  }
  return {
    network,
    category,
    status,
    identifier: normalizedString(account.identifier) ?? normalizedString(account.name) ?? null,
    spend: normalizedSpend(account.spend),
    nostr: normalizedHex64(account.nostr),
    rotation: normalizedRotation(account.rotation),
    bindings,
  };
}

/**
 * Look up a CashAccount by Identity NFT category, whatever its current
 * binding is. Returns null when the resolver does not know the category or
 * reports it on more than one network.
 */
export async function fetchCashAccountState(
  category: string,
  resolverUrl: string,
  options: FetchCashAccountOptions = {},
): Promise<CashAccountState | null> {
  const normalized = normalizedHex64(category);
  if (!normalized) return null;
  const { accounts } = await fetchResolverRecords(normalized, resolverUrl, options);
  const states = accounts
    .map(parseAccountState)
    .filter((state): state is CashAccountState => !!state && state.category === normalized);
  return states.length === 1 ? states[0] : null;
}

/**
 * Resolve a CashAccount binding through a trusted CashAccounts v2 resolver.
 * Only a current active binding matching network, category, rotation and
 * pubkey is accepted.
 */
export async function fetchResolvedCashAccount(
  binding: CashAccountExtension,
  resolverUrl: string,
  options: FetchCashAccountOptions = {},
): Promise<CashAccountBinding> {
  const { accounts, pending } = await fetchResolverRecords(binding.category, resolverUrl, options);
  const categoryAccounts = accounts.filter((account) =>
    typeof account.category === 'string'
    && account.category.toLowerCase() === binding.category
    && typeof account.network === 'string'
    && account.network.toLowerCase() === binding.network);
  const match = categoryAccounts.find((account) =>
    recordMatchesBinding(account, binding) && account.status === 'active');
  if (match) {
    return parseResolvedAccount(binding, match);
  }
  if (categoryAccounts.some((account) =>
    recordMatchesBinding(account, binding) && account.status === 'pending')) {
    throw new CashAccountVerificationError(
      'This CashAccount binding is not confirmed yet. Wait for confirmation and pair again.',
      'not_confirmed',
    );
  }
  if (pending.some((account) =>
    recordMatchesBinding(account, binding) && account.status === 'pending')) {
    throw new CashAccountVerificationError(
      'This CashAccount binding is not confirmed yet. Wait for confirmation and pair again.',
      'not_confirmed',
    );
  }
  if (categoryAccounts.length > 0) {
    throw new CashAccountVerificationError(
      'This CashAccount now resolves to a different Nostr key or rotation. Re-pair with the current CashAccount-bound key in your wallet.',
      'binding_changed',
    );
  }
  throw new CashAccountVerificationError(
    'The CashAccount resolver does not show this Nostr key as the current binding for this CashAccount.',
    'not_found',
  );
}

export interface ResolveCashAccountOptions extends FetchCashAccountOptions {
  storage?: CashAccountStorage;
  resolverUrl?: string | null;
}

export function resolveCashAccountBinding(
  binding: CashAccountExtension,
  options: ResolveCashAccountOptions = {},
): Promise<CashAccountBinding> {
  const resolverUrl = sanitizeResolverUrl(options.resolverUrl)
    ?? getCashAccountResolverUrl(options.storage);
  if (!resolverUrl) {
    return Promise.reject(new CashAccountVerificationError(
      'CashAccount verification is not configured. Set a trusted CashAccounts v2 resolver URL before signing in with a CashAccount-bound key.',
      'not_configured',
    ));
  }
  return fetchResolvedCashAccount(binding, resolverUrl, options);
}

function registryKey(network: string, category: string): string {
  return `${network}:${category}`;
}

function readRegistry(storage: CashAccountStorage): Record<string, CashAccountRecord> {
  try {
    const raw = storage.getItem(CASHACCOUNT_REGISTRY_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, CashAccountRecord> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!isRecord(value)) continue;
      const stored = parseStoredCashAccountSession(value, typeof value.pubkey === 'string' ? value.pubkey : '');
      if (!stored) continue;
      const migrations = Array.isArray(value.migrations)
        ? value.migrations.filter(isRecord).map((entry) => ({
            at: typeof entry.at === 'number' ? entry.at : 0,
            outcome: (['new', 'same', 'rotated', 'transfer'].includes(String(entry.outcome))
              ? entry.outcome
              : 'new') as CashAccountMigrationOutcome,
            fromPubkey: normalizedHex64(entry.fromPubkey) ?? null,
            fromRotation: normalizedRotation(entry.fromRotation),
            toPubkey: normalizedHex64(entry.toPubkey) ?? stored.pubkey,
            copiedKeys: typeof entry.copiedKeys === 'number' && Number.isFinite(entry.copiedKeys)
              ? Math.max(0, Math.trunc(entry.copiedKeys))
              : 0,
          }))
        : [];
      out[key] = {
        ...stored,
        updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
        migrations,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeRegistry(storage: CashAccountStorage, registry: Record<string, CashAccountRecord>): void {
  try {
    storage.setItem(CASHACCOUNT_REGISTRY_KEY, JSON.stringify(registry));
  } catch { /* ignore storage */ }
}

// Per-pubkey cryptographic state that must stay with the old identity even
// when the same CashAccount owner rotates to a new Nostr key.
const NON_MIGRATABLE_PREFIXES = [
  'bchnostr:mls:',
  'bchnostr:ts-mls:',
  'bchnostr:marmot:',
  'bchnostr:nip4e:',
  'bchnostr:biz-nsec:',
  'bchnostr:dm:',
  'bchnostr:dm-read:',
  'bchnostr:dm-receipt',
  'bchnostr:deleted-dms',
];

const NON_MIGRATABLE_KEYS = new Set([
  'bchnostr:current-user',
  'bchnostr:login-method',
  'bchnostr:wizardconnect-nip06',
  'bchnostr:owner-session',
]);

/** True when a per-pubkey localStorage entry should follow a same-owner rotation. */
export function isMigratableLocalKey(key: string, fromPubkey: string): boolean {
  if (!key.startsWith('bchnostr:')) return false;
  if (!key.includes(fromPubkey)) return false;
  if (NON_MIGRATABLE_KEYS.has(key)) return false;
  return !NON_MIGRATABLE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function listStorageKeys(storage: CashAccountStorage): string[] {
  const keys: string[] = [];
  try {
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key) keys.push(key);
      }
    }
  } catch { /* ignore storage */ }
  return keys;
}

function copyMigratableKeys(
  storage: CashAccountStorage,
  fromPubkeys: string[],
  toPubkey: string,
): string[] {
  const existingKeys = listStorageKeys(storage);
  const copied: string[] = [];
  for (const fromPubkey of fromPubkeys) {
    if (fromPubkey === toPubkey) continue;
    for (const key of existingKeys) {
      if (!isMigratableLocalKey(key, fromPubkey)) continue;
      const target = key.split(fromPubkey).join(toPubkey);
      if (target === key) continue;
      try {
        if (storage.getItem(target) !== null) continue;
        const value = storage.getItem(key);
        if (value === null) continue;
        storage.setItem(target, value);
        copied.push(target);
      } catch { /* ignore storage */ }
    }
  }
  return copied;
}

function migrateGlobalOwnerReferences(
  storage: CashAccountStorage,
  fromPubkeys: string[],
  toPubkey: string,
): string[] {
  const from = new Set(fromPubkeys);
  const changed: string[] = [];

  try {
    const raw = storage.getItem('bchnostr:business-identities');
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        let updated = false;
        const next = parsed.map((entry) => {
          if (!isRecord(entry) || typeof entry.ownerPubkey !== 'string') return entry;
          if (!from.has(entry.ownerPubkey.toLowerCase())) return entry;
          updated = true;
          return { ...entry, ownerPubkey: toPubkey };
        });
        if (updated) {
          storage.setItem('bchnostr:business-identities', JSON.stringify(next));
          changed.push('bchnostr:business-identities');
        }
      }
    }
  } catch { /* ignore malformed registry */ }

  try {
    const raw = storage.getItem('bchnostr:owner-session');
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && typeof parsed.pubkey === 'string' && from.has(parsed.pubkey.toLowerCase())) {
        storage.setItem('bchnostr:owner-session', JSON.stringify({ ...parsed, pubkey: toPubkey }));
        changed.push('bchnostr:owner-session');
      }
    }
  } catch { /* ignore malformed stash */ }

  try {
    const raw = storage.getItem('bchnostr:profiles');
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        let updated = false;
        const next: Record<string, unknown> = { ...parsed };
        for (const oldPubkey of fromPubkeys) {
          if (parsed[oldPubkey] !== undefined && next[toPubkey] === undefined) {
            next[toPubkey] = parsed[oldPubkey];
            updated = true;
          }
        }
        if (updated) {
          storage.setItem('bchnostr:profiles', JSON.stringify(next));
          changed.push('bchnostr:profiles');
        }
      }
    }
  } catch { /* ignore malformed profile cache */ }

  return changed;
}

function sameSpend(left: string | null, right: string | null): boolean {
  return !!left && !!right && left === right;
}

function uniquePubkeys(pubkeys: string[], exclude: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([exclude]);
  for (const pubkey of pubkeys) {
    if (!pubkey || seen.has(pubkey)) continue;
    seen.add(pubkey);
    out.push(pubkey);
  }
  return out;
}

/**
 * Verify and migrate local account state after a CashAccount binding change.
 *
 * - Same owner (same CashCode spend key): copy migratable local keys from the
 *   previous and historical same-owner pubkeys to the new pubkey.
 * - Different owner (transfer): copy nothing; the new owner starts clean.
 * - No previous binding: record the account, and migrate from historical
 *   same-owner bindings if the resolver reports any.
 */
export function migrateCashAccountLocalState(
  storage: CashAccountStorage,
  verified: CashAccountBinding,
  now = Date.now(),
): CashAccountMigrationResult {
  const registry = readRegistry(storage);
  const key = registryKey(verified.network, verified.category);
  const previous = registry[key] ?? null;
  const historicalSameOwner = verified.retiredBindings
    .filter((binding) =>
      binding.pubkey !== verified.pubkey
      && sameSpend(binding.spend, verified.spend))
    .map((binding) => binding.pubkey);

  let outcome: CashAccountMigrationOutcome;
  let fromPubkey: string | null = null;
  let fromRotation: number | null = null;
  let sourcePubkeys: string[] = [];

  if (!previous) {
    if (historicalSameOwner.length > 0) {
      outcome = 'rotated';
      const latest = verified.retiredBindings.find((binding) =>
        binding.pubkey !== verified.pubkey && sameSpend(binding.spend, verified.spend)
        && binding.pubkey === historicalSameOwner[0]);
      fromPubkey = latest?.pubkey ?? historicalSameOwner[0];
      fromRotation = latest?.rotation ?? null;
      sourcePubkeys = historicalSameOwner;
    } else {
      outcome = 'new';
    }
  } else if (previous.pubkey === verified.pubkey) {
    outcome = 'same';
    // Repair a previously interrupted copy from same-owner history without
    // overwriting data already present under the current key.
    sourcePubkeys = historicalSameOwner;
  } else if (sameSpend(previous.spend, verified.spend)) {
    outcome = 'rotated';
    fromPubkey = previous.pubkey;
    fromRotation = previous.rotation;
    sourcePubkeys = [...historicalSameOwner, previous.pubkey];
  } else {
    outcome = 'transfer';
  }

  sourcePubkeys = uniquePubkeys(sourcePubkeys, verified.pubkey);
  const copiedKeys = sourcePubkeys.length > 0
    ? [
        ...copyMigratableKeys(storage, sourcePubkeys, verified.pubkey),
        ...migrateGlobalOwnerReferences(storage, sourcePubkeys, verified.pubkey),
      ]
    : [];

  const record: CashAccountRecord = {
    network: verified.network,
    category: verified.category,
    rotation: verified.rotation,
    pubkey: verified.pubkey,
    identifier: verified.identifier,
    txid: verified.txid,
    spend: verified.spend,
    retiredBindings: verified.retiredBindings,
    updatedAt: now,
    migrations: [
      ...(previous?.migrations ?? []),
      {
        at: now,
        outcome,
        fromPubkey,
        fromRotation,
        toPubkey: verified.pubkey,
        copiedKeys: copiedKeys.length,
      },
    ].slice(-20),
  };
  registry[key] = record;
  writeRegistry(storage, registry);

  let notice: CashAccountMigrationNotice | null = null;
  try {
    if (outcome === 'transfer') {
      storage.removeItem(CASHACCOUNT_MIGRATION_NOTICE_KEY);
    } else if (outcome === 'rotated' && fromPubkey && copiedKeys.length > 0) {
      notice = {
        network: verified.network,
        category: verified.category,
        identifier: verified.identifier,
        fromPubkey,
        toPubkey: verified.pubkey,
        copiedKeys: copiedKeys.length,
        at: now,
      };
      storage.setItem(CASHACCOUNT_MIGRATION_NOTICE_KEY, JSON.stringify(notice));
    }
  } catch { /* ignore storage */ }

  return {
    outcome,
    fromPubkey,
    toPubkey: verified.pubkey,
    copiedKeys,
    notice,
  };
}

export function readCashAccountMigrationNotice(
  storage: CashAccountStorage,
): CashAccountMigrationNotice | null {
  try {
    const raw = storage.getItem(CASHACCOUNT_MIGRATION_NOTICE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const network = normalizedString(parsed.network, 32)?.toLowerCase() ?? null;
    const category = normalizedHex64(parsed.category);
    const fromPubkey = normalizedHex64(parsed.fromPubkey);
    const toPubkey = normalizedHex64(parsed.toPubkey);
    if (!network || !category || !fromPubkey || !toPubkey) return null;
    return {
      network,
      category,
      identifier: normalizedString(parsed.identifier) ?? null,
      fromPubkey,
      toPubkey,
      copiedKeys: typeof parsed.copiedKeys === 'number' && Number.isFinite(parsed.copiedKeys)
        ? Math.max(0, Math.trunc(parsed.copiedKeys))
        : 0,
      at: typeof parsed.at === 'number' ? parsed.at : 0,
    };
  } catch {
    return null;
  }
}

export function clearCashAccountMigrationNotice(storage: CashAccountStorage): void {
  try { storage.removeItem(CASHACCOUNT_MIGRATION_NOTICE_KEY); } catch { /* ignore storage */ }
}

export function readCashAccountRecord(
  storage: CashAccountStorage,
  network: string,
  category: string,
): CashAccountRecord | null {
  const registry = readRegistry(storage);
  return registry[registryKey(network, category)] ?? null;
}
