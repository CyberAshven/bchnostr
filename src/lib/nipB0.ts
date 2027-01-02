// NIP-B0 Web Bookmarking (kind 39701).
//
// The d tag stores the bookmark URI with the https:// prefix omitted and
// http:// preserved. Only http(s) URLs are accepted; href reconstruction is
// always validated before use as a link.

export const WEB_BOOKMARK_KIND = 39701;
export const WEB_BOOKMARK_DELETE_KIND = 5;

export interface NipB0Template {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface WebBookmark {
  kind: typeof WEB_BOOKMARK_KIND;
  /** Raw `d` tag value exactly as authored, used for address / kind 5 coordinates. */
  rawD: string;
  /** Normalized URI used for display and href reconstruction. */
  d: string;
  href: string;
  title?: string;
  description: string;
  publishedAt?: number;
  topics: string[];
  createdAt: number;
  id?: string;
  author?: string;
  address?: string;
}

export interface WebBookmarkInput {
  url: string;
  title?: string;
  description?: string;
  topics?: string[];
  publishedAt?: number;
  createdAt?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChars(value: string, allowWhitespaceControls = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 127 || (code < 32 && !(allowWhitespaceControls && (code === 9 || code === 10 || code === 13)))) {
      return true;
    }
  }
  return false;
}

function stripControlChars(value: string, allowWhitespaceControls = false): string {
  let result = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const allowedWhitespace = allowWhitespaceControls && (code === 9 || code === 10 || code === 13);
    if (code === 127 || (code < 32 && !allowedWhitespace)) continue;
    result += value[i];
  }
  return result;
}

function isHex64(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 8640000000000;
}

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(value, true)
    .trim()
    .slice(0, maxLength);
}

function cleanDescription(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(value, true).slice(0, maxLength);
}

function hasSchemeLikeColon(value: string): boolean {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  if (/^https?:\/\//i.test(value)) return false;
  // host:port (example.com:8080 or [::1]:8080) is not a URL scheme.
  if (/^[^/?#:\s]+:\d+(?:[/?#]|$)/.test(value)) return false;
  if (/^\[[0-9a-f:]+\](?::\d+)?(?:[/?#]|$)/i.test(value)) return false;
  return true;
}

/**
 * Normalize a bookmark URI for the d tag: https:// is stripped, http:// is
 * kept, host casing/default ports are normalized, credentials are rejected.
 */
export function normalizeBookmarkUri(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/\s/.test(trimmed) || hasControlChars(trimmed)) return null;
  if (trimmed.startsWith('//')) return null;
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(trimmed)) {
    if (hasSchemeLikeColon(trimmed)) return null;
    candidate = `https://${trimmed}`;
  }
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    if (url.username || url.password) return null;
    if (url.href.length > 2048) return null;
    const path = url.pathname === '/' ? '' : url.pathname;
    const suffix = `${path}${url.search}${url.hash}`;
    if (url.protocol === 'http:') return `http://${url.host}${suffix}`;
    return `${url.host}${suffix}`;
  } catch {
    return null;
  }
}

/** Reconstruct a safe http(s) href from a bookmark d tag/URI. */
export function bookmarkHref(dTag: unknown): string | null {
  if (typeof dTag !== 'string') return null;
  const trimmed = dTag.trim();
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed) || hasControlChars(trimmed)) return null;
  if (trimmed.startsWith('//')) return null;
  let candidate: string;
  if (/^http:\/\//i.test(trimmed)) candidate = trimmed;
  else if (/^https:\/\//i.test(trimmed)) candidate = trimmed;
  else {
    if (hasSchemeLikeColon(trimmed)) return null;
    candidate = `https://${trimmed}`;
  }
  const normalizedUri = normalizeBookmarkUri(candidate);
  if (!normalizedUri) return null;
  const href = normalizedUri.startsWith('http://') ? normalizedUri : `https://${normalizedUri}`;
  try {
    const url = new URL(href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password || !url.hostname) return null;
    return url.href;
  } catch {
    return null;
  }
}

function cleanTopics(topics: readonly unknown[]): string[] {
  const result: string[] = [];
  for (const raw of topics) {
    if (typeof raw !== 'string') continue;
    const topic = raw.replace(/^#/, '').trim().toLowerCase();
    if (!topic) continue;
    if (topic.length > 64 || /\s/.test(topic) || hasControlChars(topic)) {
      throw new Error('Bookmark topics must be 1-64 characters without whitespace');
    }
    if (!result.includes(topic)) result.push(topic);
    if (result.length > 20) throw new Error('Too many bookmark topics');
  }
  return result;
}

export function webBookmarkAddress(
  pubkey: string,
  dOrUrl: string,
  options: { raw?: boolean } = {},
): string | null {
  if (!isHex64(pubkey)) return null;
  const normalized = normalizeBookmarkUri(dOrUrl);
  if (!normalized) return null;
  if (options.raw) {
    if (typeof dOrUrl !== 'string' || !dOrUrl || dOrUrl.length > 2048) return null;
    return `${WEB_BOOKMARK_KIND}:${pubkey.toLowerCase()}:${dOrUrl}`;
  }
  return `${WEB_BOOKMARK_KIND}:${pubkey.toLowerCase()}:${normalized}`;
}

export function buildWebBookmarkTemplate(input: WebBookmarkInput): NipB0Template {
  const d = normalizeBookmarkUri(input.url);
  if (!d) throw new Error('Web bookmark URL must be an http:// or https:// URL without credentials');
  if (!bookmarkHref(d)) throw new Error('Web bookmark URL could not be reconstructed safely');
  const createdAt = input.createdAt ?? Math.floor(Date.now() / 1000);
  if (!isTimestamp(createdAt)) throw new Error('Invalid bookmark createdAt timestamp');
  const title = input.title === undefined ? undefined : cleanText(input.title, 300);
  if (input.title !== undefined && input.title.trim().length > 300) throw new Error('Bookmark title is too long');
  const description = input.description ?? '';
  if (typeof description !== 'string' || description.length > 10000) throw new Error('Bookmark description is too long');
  if (hasControlChars(description, true)) {
    throw new Error('Bookmark description contains control characters');
  }
  const topics = cleanTopics(input.topics ?? []);
  const publishedAt = input.publishedAt ?? createdAt;
  if (!isTimestamp(publishedAt)) throw new Error('Invalid bookmark published_at timestamp');

  const tags: string[][] = [['d', d], ['published_at', String(publishedAt)]];
  if (title) tags.push(['title', title]);
  for (const topic of topics) tags.push(['t', topic]);
  return {
    kind: WEB_BOOKMARK_KIND,
    content: description,
    tags,
    created_at: createdAt,
  };
}

export function parseWebBookmark(event: unknown): WebBookmark | null {
  if (!isRecord(event) || event.kind !== WEB_BOOKMARK_KIND) return null;
  if (!Array.isArray(event.tags) || event.tags.length > 200) return null;
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag.length === 0 || tag.length > 16) return null;
    for (const item of tag) {
      if (typeof item !== 'string' || item.length > 8192) return null;
    }
  }
  if (typeof event.content !== 'string' || event.content.length > 10000) return null;
  if (!isTimestamp(event.created_at)) return null;
  const tags = event.tags as string[][];
  const dTags = tags.filter((tag) => tag[0] === 'd');
  if (dTags.length !== 1 || typeof dTags[0][1] !== 'string') return null;
  const rawD = dTags[0][1];
  const d = normalizeBookmarkUri(rawD);
  if (!d) return null;
  const href = bookmarkHref(d);
  if (!href) return null;

  const title = cleanText(tags.find((tag) => tag[0] === 'title')?.[1], 300);
  const description = cleanDescription(event.content, 10000);
  let publishedAt: number | undefined;
  const publishedRaw = tags.find((tag) => tag[0] === 'published_at')?.[1];
  if (typeof publishedRaw === 'string' && /^\d+$/.test(publishedRaw)) {
    const parsed = Number(publishedRaw);
    if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 8640000000000) publishedAt = parsed;
  }
  const topics: string[] = [];
  for (const tag of tags) {
    if (tag[0] !== 't' || typeof tag[1] !== 'string') continue;
    const topic = tag[1].replace(/^#/, '').trim().toLowerCase();
    if (!topic || topic.length > 64 || /\s/.test(topic) || hasControlChars(topic)) continue;
    if (!topics.includes(topic)) topics.push(topic);
    if (topics.length >= 20) break;
  }

  const bookmark: WebBookmark = {
    kind: WEB_BOOKMARK_KIND,
    rawD,
    d,
    href,
    description,
    topics,
    createdAt: event.created_at,
  };
  if (title) bookmark.title = title;
  if (publishedAt !== undefined) bookmark.publishedAt = publishedAt;
  if (isHex64(event.pubkey)) {
    bookmark.author = event.pubkey.toLowerCase();
    bookmark.address = webBookmarkAddress(bookmark.author, rawD, { raw: true }) ?? undefined;
  }
  if (isHex64(event.id)) bookmark.id = event.id.toLowerCase();
  return bookmark;
}

/** Kind 5 tags deleting a web bookmark by its addressable coordinate. */
export function buildWebBookmarkDeleteTemplate(input: {
  pubkey: string;
  dOrUrl: string;
  /** Preserve dOrUrl as the exact raw coordinate instead of normalizing it. */
  raw?: boolean;
  reason?: string;
  createdAt?: number;
}): NipB0Template {
  const address = webBookmarkAddress(input.pubkey, input.dOrUrl, { raw: input.raw === true });
  if (!address) throw new Error('Cannot delete bookmark: invalid pubkey or bookmark URL');
  const reason = cleanText(input.reason ?? '', 500);
  return {
    kind: WEB_BOOKMARK_DELETE_KIND,
    content: reason,
    tags: [
      ['a', address],
      ['k', String(WEB_BOOKMARK_KIND)],
    ],
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}
