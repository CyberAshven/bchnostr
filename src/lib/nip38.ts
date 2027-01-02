// NIP-38 User Statuses (kind 30315 addressable events).

import { buildCustomEmojiTag } from './nip30';
import { safeUrl } from './podcast';

export const STATUS_KIND = 30315;

export const STATUS_TYPES = ['general', 'music', 'other'] as const;
export type KnownStatusType = (typeof STATUS_TYPES)[number];

const MAX_STATUS_TYPE_LENGTH = 64;
const MAX_STATUS_CONTENT = 1000;
const MAX_STATUS_URL = 2048;

export interface UserStatus {
  type: string;
  content: string;
  url?: string;
  expiration?: number;
  emojiTags: string[][];
  createdAt: number;
  eventId?: string;
  pubkey?: string;
}

export interface UserStatusInput {
  type?: string;
  content: string;
  url?: string;
  expiration?: number;
  emojiTags?: string[][];
  createdAt?: number;
}

export interface RawStatusEvent {
  id?: unknown;
  pubkey?: unknown;
  kind?: unknown;
  content?: unknown;
  tags?: unknown;
  created_at?: unknown;
}

export interface StatusTemplate {
  kind: typeof STATUS_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface ResolveStatusOptions {
  pubkey?: string;
  now?: number;
}

function stripStatusTypeControls(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const isControl = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    out += isControl ? ' ' : char;
  }
  return out;
}

/**
 * NIP-38 allows arbitrary `d` status types besides general/music/other.
 * Preserve custom values instead of collapsing them to "general", while
 * stripping control characters, collapsing whitespace and bounding length.
 */
function sanitizeStatusType(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = stripStatusTypeControls(value)
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;
  return clean.slice(0, MAX_STATUS_TYPE_LENGTH).trim() || null;
}

/** Allow http(s) links or the Spotify URI form used by the NIP-38 examples. */
export function safeStatusUrl(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > MAX_STATUS_URL) return null;
  const http = safeUrl(value);
  if (http) return http;
  if (/^spotify:[a-z]+:[^\s]+$/i.test(value) && value.length <= 512) return value;
  return null;
}

function parseEmojiTags(tags: string[][]): string[][] {
  const out: string[][] = [];
  for (const tag of tags) {
    if (tag[0] !== 'emoji') continue;
    const built = buildCustomEmojiTag(tag[1] ?? '', tag[2] ?? '', tag[3]);
    if (built) out.push(built);
  }
  return out;
}

export function buildUserStatusTemplate(input: UserStatusInput): StatusTemplate {
  if (!input || typeof input.content !== 'string') {
    throw new Error('Status content must be a string');
  }
  if (input.type !== undefined && typeof input.type !== 'string') {
    throw new Error('Invalid status type');
  }
  const type = (typeof input.type === 'string' ? sanitizeStatusType(input.type) : null) || 'general';

  const content = input.content.trim();
  if (content.length > MAX_STATUS_CONTENT) throw new Error('Status content is too long');

  const tags: string[][] = [['d', type]];

  if (input.url !== undefined && input.url.trim() !== '') {
    const url = safeStatusUrl(input.url);
    if (!url) throw new Error('Invalid status URL');
    tags.push(['r', url]);
  }

  if (input.expiration !== undefined) {
    if (!Number.isInteger(input.expiration) || input.expiration <= 0) {
      throw new Error('Invalid status expiration');
    }
    tags.push(['expiration', String(input.expiration)]);
  }

  if (input.emojiTags !== undefined) {
    for (const tag of input.emojiTags) {
      if (!Array.isArray(tag) || tag[0] !== 'emoji') throw new Error('Invalid emoji tag');
      const built = buildCustomEmojiTag(
        typeof tag[1] === 'string' ? tag[1] : '',
        typeof tag[2] === 'string' ? tag[2] : '',
        typeof tag[3] === 'string' ? tag[3] : undefined,
      );
      if (!built) throw new Error('Invalid emoji tag');
      tags.push(built);
    }
  }

  return {
    kind: STATUS_KIND,
    content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseUserStatus(event: RawStatusEvent | null | undefined): UserStatus | null {
  if (!event || event.kind !== STATUS_KIND || typeof event.content !== 'string') return null;

  const rawTags = Array.isArray(event.tags) ? event.tags : [];
  const tags: string[][] = [];
  for (const tag of rawTags) {
    if (!Array.isArray(tag) || !tag.every((cell): cell is string => typeof cell === 'string')) continue;
    tags.push(tag);
  }

  const dTag = tags.find((tag) => tag[0] === 'd');
  const type = sanitizeStatusType(dTag?.[1] ?? '') || 'general';

  let url: string | undefined;
  for (const tag of tags) {
    if (tag[0] !== 'r') continue;
    const safe = safeStatusUrl(tag[1]);
    if (safe) {
      url = safe;
      break;
    }
  }

  let expiration: number | undefined;
  for (const tag of tags) {
    if (tag[0] !== 'expiration') continue;
    if (typeof tag[1] !== 'string' || !/^\d+$/.test(tag[1])) continue;
    const parsed = Number(tag[1]);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      expiration = parsed;
      break;
    }
  }

  const content = event.content.trim().slice(0, MAX_STATUS_CONTENT);
  const createdAt = typeof event.created_at === 'number' && Number.isFinite(event.created_at)
    ? event.created_at
    : 0;

  return {
    type,
    content,
    ...(url ? { url } : {}),
    ...(expiration !== undefined ? { expiration } : {}),
    emojiTags: parseEmojiTags(tags),
    createdAt,
    ...(typeof event.id === 'string' && event.id ? { eventId: event.id } : {}),
    ...(typeof event.pubkey === 'string' && event.pubkey ? { pubkey: event.pubkey } : {}),
  };
}

export function isStatusCleared(status: Pick<UserStatus, 'content'>): boolean {
  return status.content.trim() === '';
}

export function isStatusExpired(
  status: Pick<UserStatus, 'expiration'>,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  return status.expiration !== undefined && status.expiration <= nowSeconds;
}

export function isStatusActive(
  status: Pick<UserStatus, 'content' | 'expiration'>,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  return !isStatusCleared(status) && !isStatusExpired(status, nowSeconds);
}

function newerStatus(a: UserStatus, b: UserStatus): boolean {
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt;
  // NIP-01 replaceable tie-break: lowest event id wins on equal created_at.
  const aId = a.eventId ?? '';
  const bId = b.eventId ?? '';
  if (aId && bId) return aId < bId;
  if (aId && !bId) return true;
  return false;
}

/**
 * Keep only the newest kind 30315 per `d` type, then drop cleared and expired
 * statuses. A newer clear suppresses older values for the same type.
 */
export function latestStatusesByType(
  events: readonly RawStatusEvent[],
  options: ResolveStatusOptions = {},
): Map<string, UserStatus> {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const newest = new Map<string, UserStatus>();

  for (const event of events) {
    if (options.pubkey && event.pubkey !== options.pubkey) continue;
    const parsed = parseUserStatus(event);
    if (!parsed) continue;
    const existing = newest.get(parsed.type);
    if (!existing || newerStatus(parsed, existing)) newest.set(parsed.type, parsed);
  }

  const active = new Map<string, UserStatus>();
  for (const [type, status] of newest) {
    if (isStatusActive(status, now)) active.set(type, status);
  }
  return active;
}

/** Pick the newest active status from already-parsed statuses. */
export function resolveActiveDisplayStatus(
  statuses: Iterable<UserStatus>,
  nowSeconds = Math.floor(Date.now() / 1000),
): UserStatus | null {
  let best: UserStatus | null = null;
  for (const status of statuses) {
    if (!isStatusActive(status, nowSeconds)) continue;
    if (!best || newerStatus(status, best)) best = status;
  }
  return best;
}

/** Pick the newest active status across all status types. */
export function resolveDisplayStatus(
  events: readonly RawStatusEvent[],
  options: ResolveStatusOptions = {},
): UserStatus | null {
  const active = [...latestStatusesByType(events, options).values()];
  return resolveActiveDisplayStatus(active, options.now ?? Math.floor(Date.now() / 1000));
}

export function buildClearStatusTemplate(type = 'general', createdAt?: number): StatusTemplate {
  return buildUserStatusTemplate({ type, content: '', createdAt });
}
