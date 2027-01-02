// NIP-39 Linking Profiles to Other Platforms (kind 10011).

import { nip19 } from 'nostr-tools';
import { safeUrl } from './podcast';

export const LINKED_ACCOUNTS_KIND = 10011;

export const SUPPORTED_LINK_PLATFORMS = [
  'github',
  'twitter',
  'mastodon',
  'telegram',
  'bluesky',
  'discord',
] as const;
export type LinkPlatform = (typeof SUPPORTED_LINK_PLATFORMS)[number];

export const VERIFICATION_TEXT_PREFIX = 'Verifying that I control the following Nostr public key: ';

export type LinkedAccountVerificationStatus = 'verified' | 'unverified' | 'unsupported' | 'error';

export interface LinkedAccountVerification {
  status: LinkedAccountVerificationStatus;
  reason?: string;
}

export type AccountVerificationMode = 'github' | 'bluesky' | 'mastodon' | 'unsupported';

export interface LinkedAccountInput {
  platform: string;
  identity: string;
  proof: string;
  extraCells?: readonly string[];
}

export interface LinkedAccount {
  platform: LinkPlatform;
  identity: string;
  proof: string;
  proofUrl: string | null;
  extraCells: string[];
  verification: AccountVerificationMode;
}

export interface ParsedLinkedAccounts {
  accounts: LinkedAccount[];
  unknownTags: string[][];
}

export interface LinkedAccountsTemplate {
  kind: typeof LINKED_ACCOUNTS_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface BuildLinkedAccountsInput {
  accounts: LinkedAccountInput[];
  unknownTags?: readonly (readonly string[])[];
  createdAt?: number;
}

export interface VerificationFetchOptions {
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  maxResponseBytes?: number;
  cacheTtlMs?: number;
  bypassCache?: boolean;
}

interface MastodonIdentity {
  instance: string;
  host: string;
  username: string;
}

const PLATFORM_RE = /^[a-z0-9._/-]{1,64}$/;
const GITHUB_USER_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const GIST_ID_RE = /^[0-9a-f]{16,64}$/;
const TWITTER_USER_RE = /^[a-z0-9_]{1,15}$/;
const TWEET_ID_RE = /^\d{1,25}$/;
const MASTODON_IDENTITY_RE = /^((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?::(\d{1,5}))?\/@([a-z0-9_.-]{1,64})$/;
const MASTODON_STATUS_RE = /^\d{1,30}$/;
const TELEGRAM_USER_RE = /^\d{1,20}$/;
const TELEGRAM_PROOF_RE = /^[A-Za-z0-9_]{3,64}\/\d{1,20}$/;
const BLUESKY_HANDLE_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const BLUESKY_RKEY_RE = /^[A-Za-z0-9._~-]{1,128}$/;
const DISCORD_USER_RE = /^[a-z0-9_.]{2,32}$/;
const DISCORD_PROOF_RE = /^\d{1,25}\/\d{1,25}\/\d{1,25}$/;

const DEFAULT_TIMEOUT_MS = 6000;
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 256;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSupportedPlatform(value: string): value is LinkPlatform {
  return (SUPPORTED_LINK_PLATFORMS as readonly string[]).includes(value);
}

function verificationMode(platform: LinkPlatform): AccountVerificationMode {
  if (platform === 'github' || platform === 'bluesky' || platform === 'mastodon') return platform;
  return 'unsupported';
}

function parseMastodonIdentity(identity: string): MastodonIdentity | null {
  const match = MASTODON_IDENTITY_RE.exec(identity);
  if (!match) return null;
  const host = match[1];
  const port = match[2];
  const username = match[3];
  const instance = port ? `${host}:${port}` : host;
  return { instance, host, username };
}

/** Split `platform:identity` without allowing a colon in the platform name. */
export function parseLinkedAccountCell(cell: string): { platform: string; identity: string } | null {
  if (typeof cell !== 'string') return null;
  const index = cell.indexOf(':');
  if (index <= 0 || index === cell.length - 1) return null;
  const platform = cell.slice(0, index).trim().toLowerCase();
  const identity = cell.slice(index + 1).trim();
  if (!platform || !identity || !PLATFORM_RE.test(platform)) return null;
  return { platform, identity };
}

function buildProofUrl(platform: LinkPlatform, identity: string, proof: string): string | null {
  let raw = '';
  if (platform === 'github') raw = `https://gist.github.com/${identity}/${proof}`;
  else if (platform === 'twitter') raw = `https://twitter.com/${identity}/status/${proof}`;
  else if (platform === 'mastodon') {
    const parsed = parseMastodonIdentity(identity);
    if (!parsed) return null;
    raw = `https://${parsed.instance}/@${parsed.username}/${proof}`;
  } else if (platform === 'telegram') raw = `https://t.me/${proof}`;
  else if (platform === 'bluesky') {
    raw = `https://bsky.app/profile/${encodeURIComponent(identity)}/post/${encodeURIComponent(proof)}`;
  } else if (platform === 'discord') raw = `https://discord.com/channels/${proof}`;
  return safeUrl(raw) || null;
}

/**
 * Validate and normalize a claim. Returns null when the platform, identity
 * or proof format is invalid for that platform.
 */
export function normalizeLinkedAccount(input: LinkedAccountInput): LinkedAccount | null {
  if (!input || typeof input !== 'object') return null;
  const platformRaw = typeof input.platform === 'string' ? input.platform.trim().toLowerCase() : '';
  if (!platformRaw || !PLATFORM_RE.test(platformRaw) || !isSupportedPlatform(platformRaw)) return null;
  const platform = platformRaw;
  const identity = typeof input.identity === 'string' ? input.identity.trim().toLowerCase() : '';
  let proof = typeof input.proof === 'string' ? input.proof.trim() : '';
  if (!identity || !proof) return null;

  switch (platform) {
    case 'github':
      proof = proof.toLowerCase();
      if (!GITHUB_USER_RE.test(identity) || !GIST_ID_RE.test(proof)) return null;
      break;
    case 'twitter':
      if (!TWITTER_USER_RE.test(identity) || !TWEET_ID_RE.test(proof)) return null;
      break;
    case 'mastodon': {
      const parsed = parseMastodonIdentity(identity);
      if (!parsed || !MASTODON_STATUS_RE.test(proof)) return null;
      break;
    }
    case 'telegram':
      if (!TELEGRAM_USER_RE.test(identity) || !TELEGRAM_PROOF_RE.test(proof)) return null;
      break;
    case 'bluesky':
      if (identity.length > 253 || !BLUESKY_HANDLE_RE.test(identity) || !BLUESKY_RKEY_RE.test(proof)) return null;
      break;
    case 'discord':
      if (!DISCORD_USER_RE.test(identity) || !DISCORD_PROOF_RE.test(proof)) return null;
      break;
  }

  const extraCells = Array.isArray(input.extraCells)
    ? input.extraCells.filter((cell): cell is string => typeof cell === 'string')
    : [];

  return {
    platform,
    identity,
    proof,
    proofUrl: buildProofUrl(platform, identity, proof),
    extraCells,
    verification: verificationMode(platform),
  };
}

/** Build a proof URL for a claim without requiring a full normalized object. */
export function linkedAccountProofUrl(platform: string, identity: string, proof: string): string | null {
  return normalizeLinkedAccount({ platform, identity, proof })?.proofUrl ?? null;
}

export function parseLinkedAccounts(tags: unknown): ParsedLinkedAccounts {
  const accounts: LinkedAccount[] = [];
  const unknownTags: string[][] = [];
  if (!Array.isArray(tags)) return { accounts, unknownTags };

  for (const tag of tags) {
    if (!Array.isArray(tag) || !tag.every((cell): cell is string => typeof cell === 'string')) continue;
    if (tag[0] !== 'i') {
      unknownTags.push([...tag]);
      continue;
    }
    if (tag.length < 3) {
      unknownTags.push([...tag]);
      continue;
    }
    const cell = parseLinkedAccountCell(tag[1]);
    if (!cell) {
      unknownTags.push([...tag]);
      continue;
    }
    const account = normalizeLinkedAccount({
      platform: cell.platform,
      identity: cell.identity,
      proof: tag[2],
      extraCells: tag.slice(3),
    });
    if (!account) {
      unknownTags.push([...tag]);
      continue;
    }
    accounts.push(account);
  }
  return { accounts, unknownTags };
}

export function parseLinkedAccountsEvent(
  event: { kind?: unknown; tags?: unknown } | null | undefined,
): ParsedLinkedAccounts | null {
  if (!event || event.kind !== LINKED_ACCOUNTS_KIND) return null;
  return parseLinkedAccounts(event.tags);
}

/**
 * Build a kind 10011 replaceable list. Extra `i` tag cells and non-claim tags
 * parsed from an existing event are preserved.
 */
export function buildLinkedAccountsTemplate(input: BuildLinkedAccountsInput): LinkedAccountsTemplate {
  if (!input || !Array.isArray(input.accounts)) throw new Error('Linked accounts must be an array');
  const tags: string[][] = [];

  for (const raw of input.accounts) {
    const account = normalizeLinkedAccount(raw);
    if (!account) throw new Error('Invalid linked account claim');
    tags.push([
      'i',
      `${account.platform}:${account.identity}`,
      account.proof,
      ...account.extraCells,
    ]);
  }

  for (const tag of input.unknownTags ?? []) {
    if (!Array.isArray(tag) || !tag.every((cell): cell is string => typeof cell === 'string')) {
      throw new Error('Invalid preserved tag');
    }
    tags.push([...tag]);
  }

  return {
    kind: LINKED_ACCOUNTS_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function verificationText(npub: string): string {
  const clean = typeof npub === 'string' ? npub.trim() : '';
  if (!clean) throw new Error('npub is required');
  return `${VERIFICATION_TEXT_PREFIX}${clean}`;
}

export function verificationTextForPubkey(pubkey: string): string | null {
  if (!/^[0-9a-f]{64}$/i.test(pubkey)) return null;
  try {
    return verificationText(nip19.npubEncode(pubkey.toLowerCase()));
  } catch {
    return null;
  }
}

/** NIP-39 says accept any proof that contains the user's npub. */
export function proofContainsNpub(text: string, npub: string): boolean {
  const clean = typeof npub === 'string' ? npub.trim() : '';
  return !!clean && typeof text === 'string' && text.includes(clean);
}

// ── Verification cache ──────────────────────────────────────────────

interface CacheEntry {
  expiresAt: number;
  result: LinkedAccountVerification;
}

const verificationCache = new Map<string, CacheEntry>();
const verificationInflight = new Map<string, Promise<LinkedAccountVerification>>();

function cacheKey(account: LinkedAccount, npub: string): string {
  return `${account.platform}:${account.identity}:${account.proof}:${npub.trim()}`;
}

export function clearLinkedAccountVerificationCache(): void {
  verificationCache.clear();
  verificationInflight.clear();
}

export function getCachedLinkedAccountVerification(
  account: LinkedAccountInput,
  npub: string,
): LinkedAccountVerification | null {
  const normalized = normalizeLinkedAccount(account);
  const cleanNpub = typeof npub === 'string' ? npub.trim() : '';
  if (!normalized || !cleanNpub) return null;
  const key = cacheKey(normalized, cleanNpub);
  const entry = verificationCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    verificationCache.delete(key);
    return null;
  }
  return { ...entry.result };
}

function storeVerification(key: string, result: LinkedAccountVerification, ttlMs: number): void {
  if (verificationCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = verificationCache.keys().next().value;
    if (oldest !== undefined) verificationCache.delete(oldest);
  }
  verificationCache.set(key, {
    expiresAt: Date.now() + Math.max(0, ttlMs),
    result: { ...result },
  });
}

// ── Bounded HTTP fetch ──────────────────────────────────────────────

type FetchJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: string; httpStatus?: number };

async function readBoundedText(res: Response, maxBytes: number): Promise<string | null> {
  const lengthHeader = res.headers?.get?.('content-length');
  if (lengthHeader) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > maxBytes) return null;
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  const text = await res.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) return null;
  return text;
}

async function fetchJsonBounded(
  url: string,
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
  timeoutMs: number,
  maxBytes: number,
  headers: Record<string, string> = {},
): Promise<FetchJsonResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...headers },
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}`, httpStatus: res.status };
    const text = await readBoundedText(res, maxBytes);
    if (text === null) return { ok: false, reason: 'Response too large' };
    try {
      return { ok: true, data: JSON.parse(text) as unknown };
    } catch {
      return { ok: false, reason: 'Invalid JSON response' };
    }
  } catch (error) {
    const name = isRecord(error) && typeof error.name === 'string' ? error.name : '';
    if (timedOut || name === 'AbortError') return { ok: false, reason: 'Request timed out' };
    return { ok: false, reason: 'Network error' };
  } finally {
    clearTimeout(timer);
  }
}

function resolveFetch(
  options: VerificationFetchOptions,
): ((input: string, init?: RequestInit) => Promise<Response>) | null {
  if (options.fetchImpl) return options.fetchImpl;
  const candidate = (globalThis as { fetch?: (input: string, init?: RequestInit) => Promise<Response> }).fetch;
  return typeof candidate === 'function' ? candidate.bind(globalThis) : null;
}

function httpFailure(result: Extract<FetchJsonResult, { ok: false }>): LinkedAccountVerification {
  if (result.httpStatus === 404 || result.httpStatus === 410) {
    return { status: 'unverified', reason: 'Proof not found' };
  }
  if (result.httpStatus !== undefined) {
    return { status: 'error', reason: `Proof service returned HTTP ${result.httpStatus}` };
  }
  return { status: 'error', reason: result.reason };
}

function validNpub(npub: string): string {
  return typeof npub === 'string' ? npub.trim() : '';
}

// ── GitHub gist proof ───────────────────────────────────────────────

export async function verifyGithubClaim(
  identity: string,
  proof: string,
  npub: string,
  options: VerificationFetchOptions = {},
): Promise<LinkedAccountVerification> {
  const account = normalizeLinkedAccount({ platform: 'github', identity, proof });
  if (!account) return { status: 'unverified', reason: 'Invalid GitHub claim' };
  const cleanNpub = validNpub(npub);
  if (!cleanNpub) return { status: 'unverified', reason: 'Missing Nostr public key' };
  const fetchImpl = resolveFetch(options);
  if (!fetchImpl) return { status: 'error', reason: 'Fetch is unavailable' };

  const url = `https://api.github.com/gists/${encodeURIComponent(account.proof)}`;
  const res = await fetchJsonBounded(
    url,
    fetchImpl,
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
    { Accept: 'application/vnd.github+json' },
  );
  if (!res.ok) return httpFailure(res);
  if (!isRecord(res.data)) return { status: 'unverified', reason: 'Unexpected GitHub response' };

  const owner = isRecord(res.data.owner) ? res.data.owner : null;
  const ownerLogin = owner && typeof owner.login === 'string' ? owner.login.trim().toLowerCase() : '';
  if (!ownerLogin) return { status: 'unverified', reason: 'Gist has no owner' };
  if (ownerLogin !== account.identity) {
    return { status: 'unverified', reason: 'Gist owner does not match GitHub identity' };
  }

  const files = isRecord(res.data.files) ? res.data.files : null;
  if (!files) return { status: 'unverified', reason: 'Gist has no files' };
  const fileValues = Object.values(files);
  if (fileValues.length === 0) return { status: 'unverified', reason: 'Gist has no files' };
  for (const file of fileValues) {
    if (!isRecord(file) || typeof file.content !== 'string') continue;
    if (proofContainsNpub(file.content, cleanNpub)) return { status: 'verified' };
  }
  return { status: 'unverified', reason: 'Gist does not contain your npub' };
}

// ── Bluesky public API proof ────────────────────────────────────────

export async function verifyBlueskyClaim(
  identity: string,
  proof: string,
  npub: string,
  options: VerificationFetchOptions = {},
): Promise<LinkedAccountVerification> {
  const account = normalizeLinkedAccount({ platform: 'bluesky', identity, proof });
  if (!account) return { status: 'unverified', reason: 'Invalid Bluesky claim' };
  const cleanNpub = validNpub(npub);
  if (!cleanNpub) return { status: 'unverified', reason: 'Missing Nostr public key' };
  const fetchImpl = resolveFetch(options);
  if (!fetchImpl) return { status: 'error', reason: 'Fetch is unavailable' };

  const atUri = `at://${account.identity}/app.bsky.feed.post/${account.proof}`;
  const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}`;
  const res = await fetchJsonBounded(
    url,
    fetchImpl,
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
  );
  if (!res.ok) return httpFailure(res);
  if (!isRecord(res.data)) return { status: 'unverified', reason: 'Unexpected Bluesky response' };

  const thread = isRecord(res.data.thread) ? res.data.thread : null;
  const post = (thread && isRecord(thread.post) ? thread.post : null)
    ?? (isRecord(res.data.post) ? res.data.post : null);
  if (!post) return { status: 'unverified', reason: 'Bluesky post not found' };

  const author = isRecord(post.author) ? post.author : null;
  const handle = author && typeof author.handle === 'string' ? author.handle.trim().toLowerCase() : '';
  if (handle !== account.identity) {
    return { status: 'unverified', reason: 'Post author does not match Bluesky handle' };
  }
  const record = isRecord(post.record) ? post.record : null;
  const text = record && typeof record.text === 'string' ? record.text : '';
  if (!proofContainsNpub(text, cleanNpub)) {
    return { status: 'unverified', reason: 'Post does not contain your npub' };
  }
  return { status: 'verified' };
}

// ── Mastodon public API proof ───────────────────────────────────────

export async function verifyMastodonClaim(
  identity: string,
  proof: string,
  npub: string,
  options: VerificationFetchOptions = {},
): Promise<LinkedAccountVerification> {
  const account = normalizeLinkedAccount({ platform: 'mastodon', identity, proof });
  if (!account) return { status: 'unverified', reason: 'Invalid Mastodon claim' };
  const cleanNpub = validNpub(npub);
  if (!cleanNpub) return { status: 'unverified', reason: 'Missing Nostr public key' };
  const fetchImpl = resolveFetch(options);
  if (!fetchImpl) return { status: 'error', reason: 'Fetch is unavailable' };
  const parsed = parseMastodonIdentity(account.identity);
  if (!parsed) return { status: 'unverified', reason: 'Invalid Mastodon claim' };

  const url = `https://${parsed.instance}/api/v1/statuses/${encodeURIComponent(account.proof)}`;
  const res = await fetchJsonBounded(
    url,
    fetchImpl,
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
  );
  if (!res.ok) return httpFailure(res);
  if (!isRecord(res.data)) return { status: 'unverified', reason: 'Unexpected Mastodon response' };

  const author = isRecord(res.data.account) ? res.data.account : null;
  const username = author && typeof author.username === 'string' ? author.username.trim().toLowerCase() : '';
  const acct = author && typeof author.acct === 'string' ? author.acct.trim().toLowerCase() : '';
  if (username !== parsed.username) {
    return { status: 'unverified', reason: 'Post author does not match Mastodon identity' };
  }
  if (acct.includes('@')) {
    const domain = acct.slice(acct.indexOf('@') + 1);
    if (domain !== parsed.host && domain !== parsed.instance) {
      return { status: 'unverified', reason: 'Post author instance does not match Mastodon identity' };
    }
  }
  const rawContent = typeof res.data.content === 'string' ? res.data.content : '';
  const text = rawContent.replace(/<[^>]*>/g, ' ');
  if (!proofContainsNpub(text, cleanNpub)) {
    return { status: 'unverified', reason: 'Post does not contain your npub' };
  }
  return { status: 'verified' };
}

async function runVerification(
  account: LinkedAccount,
  npub: string,
  options: VerificationFetchOptions,
): Promise<LinkedAccountVerification> {
  if (account.verification === 'github') {
    return verifyGithubClaim(account.identity, account.proof, npub, options);
  }
  if (account.verification === 'bluesky') {
    return verifyBlueskyClaim(account.identity, account.proof, npub, options);
  }
  if (account.verification === 'mastodon') {
    return verifyMastodonClaim(account.identity, account.proof, npub, options);
  }
  return {
    status: 'unsupported',
    reason: `Automatic verification is not available for ${account.platform}`,
  };
}

/**
 * Verify a linked-account claim. Results are cached in memory by claim+npub
 * and concurrent calls share one in-flight request. Nothing is reported as
 * verified unless the proof service check succeeds.
 */
export async function verifyLinkedAccount(
  account: LinkedAccountInput,
  npub: string,
  options: VerificationFetchOptions = {},
): Promise<LinkedAccountVerification> {
  const normalized = normalizeLinkedAccount(account);
  if (!normalized) return { status: 'unverified', reason: 'Invalid linked account claim' };
  const cleanNpub = validNpub(npub);
  if (!cleanNpub) return { status: 'unverified', reason: 'Missing Nostr public key' };
  if (normalized.verification === 'unsupported') {
    return runVerification(normalized, cleanNpub, options);
  }

  const key = cacheKey(normalized, cleanNpub);
  if (!options.bypassCache) {
    const cached = verificationCache.get(key);
    if (cached) {
      if (cached.expiresAt > Date.now()) return { ...cached.result };
      verificationCache.delete(key);
    }
    const pending = verificationInflight.get(key);
    if (pending) return pending;
  }

  const promise = runVerification(normalized, cleanNpub, options).then((result) => {
    storeVerification(key, result, options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
    return { ...result };
  }).finally(() => {
    if (verificationInflight.get(key) === promise) verificationInflight.delete(key);
  });
  verificationInflight.set(key, promise);
  return promise;
}
