// NIP-54 Wiki: kind 30818 articles, kind 30819 redirects, kind 818 merge requests.

export const WIKI_ARTICLE_KIND = 30818;
export const WIKI_REDIRECT_KIND = 30819;
export const WIKI_MERGE_REQUEST_KIND = 818;

export const WIKI_MAX_CONTENT = 64 * 1024;
export const WIKI_MAX_D = 200;
export const WIKI_MAX_TITLE = 200;
export const WIKI_MAX_SUMMARY = 500;
export const WIKI_MAX_MERGE_CONTENT = 16 * 1024;
export const WIKI_MAX_REFERENCES = 20;

const HEX64 = /^[0-9a-f]{64}$/i;
const RELAY_RE = /^wss?:\/\/[^\s]+$/i;
const ADDRESS_RE = /^(\d+):([0-9a-f]{64}):(.+)$/i;

/**
 * NIP-54 d-tag normalization:
 * lower-case, whitespace -> "-", remove punctuation/symbols, collapse and
 * trim hyphens, preserve non-ASCII letters/numbers.
 */
export function normalizeWikiDTag(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/gu, '-')
    .replace(/[^\p{L}\p{N}\p{M}-]/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export interface WikiCoordinate {
  pubkey: string;
  d: string;
}

export interface WikiReference {
  eventId?: string;
  address?: string;
  relay?: string;
}

export interface WikiArticleInput {
  d: string;
  title?: string;
  summary?: string;
  content: string;
  forks?: WikiReference[];
  defers?: WikiReference[];
  createdAt?: number;
}

export interface ParsedWikiArticle {
  kind: typeof WIKI_ARTICLE_KIND;
  d: string;
  title: string;
  summary: string;
  content: string;
  forks: WikiReference[];
  defers: WikiReference[];
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export interface WikiTemplate {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

function cleanText(value: string | undefined, max: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  const cleaned = value.replace(/[\r\n]+/g, ' ').trim();
  if (cleaned.length > max) throw new Error(`${label} is too long`);
  return cleaned || undefined;
}

function cleanDTag(d: string): string {
  if (typeof d !== 'string') throw new Error('Wiki d tag is required');
  const normalized = normalizeWikiDTag(d);
  if (!normalized) throw new Error('Wiki d tag is required');
  if (normalized.length > WIKI_MAX_D) throw new Error('Wiki d tag is too long');
  return normalized;
}

function validCoordinate(pubkey: string, d: string): WikiCoordinate {
  if (!HEX64.test(pubkey)) throw new Error('Wiki pubkey must be 64 hex characters');
  return { pubkey: pubkey.toLowerCase(), d: cleanDTag(d) };
}

export function wikiAddress(pubkey: string, d: string): string {
  const coord = validCoordinate(pubkey, d);
  return `${WIKI_ARTICLE_KIND}:${coord.pubkey}:${coord.d}`;
}

export function parseWikiAddress(value: string): WikiCoordinate | null {
  const match = ADDRESS_RE.exec(value.trim());
  if (!match || Number(match[1]) !== WIKI_ARTICLE_KIND) return null;
  if (!HEX64.test(match[2])) return null;
  const d = normalizeWikiDTag(match[3]);
  if (!d || d.length > WIKI_MAX_D) return null;
  return { pubkey: match[2].toLowerCase(), d };
}

function cleanReference(ref: WikiReference): WikiReference {
  const out: WikiReference = {};
  if (ref.eventId !== undefined) {
    if (!HEX64.test(ref.eventId)) throw new Error('Wiki reference event id must be 64 hex characters');
    out.eventId = ref.eventId.toLowerCase();
  }
  if (ref.address !== undefined) {
    if (!parseWikiAddress(ref.address)) throw new Error('Wiki reference address must be 30818:<pubkey>:<d>');
    const parsed = parseWikiAddress(ref.address)!;
    out.address = `${WIKI_ARTICLE_KIND}:${parsed.pubkey}:${parsed.d}`;
  }
  if (!out.eventId && !out.address) throw new Error('Wiki reference needs an event id or address');
  if (ref.relay !== undefined) {
    if (!RELAY_RE.test(ref.relay.trim())) throw new Error('Wiki reference relay must be a ws(s) URL');
    out.relay = ref.relay.trim();
  }
  return out;
}

function referenceTags(refs: WikiReference[] | undefined, marker: 'fork' | 'defer'): string[][] {
  if (!refs) return [];
  if (!Array.isArray(refs)) throw new Error('Wiki references must be an array');
  if (refs.length > WIKI_MAX_REFERENCES) throw new Error('Too many wiki references');
  const tags: string[][] = [];
  for (const raw of refs) {
    const ref = cleanReference(raw);
    const relay = ref.relay ?? '';
    if (ref.address) tags.push(['a', ref.address, relay, marker]);
    if (ref.eventId) tags.push(['e', ref.eventId, relay, marker]);
  }
  return tags;
}

export function buildWikiArticleTemplate(input: WikiArticleInput): WikiTemplate {
  if (!input || typeof input !== 'object') throw new Error('Article input is required');
  const d = cleanDTag(input.d);
  if (typeof input.content !== 'string' || !input.content.trim()) throw new Error('Wiki article content is required');
  if (input.content.length > WIKI_MAX_CONTENT) throw new Error('Wiki article content is too large');
  const title = cleanText(input.title, WIKI_MAX_TITLE, 'Wiki title');
  const summary = cleanText(input.summary, WIKI_MAX_SUMMARY, 'Wiki summary');
  const tags: string[][] = [['d', d]];
  if (title) tags.push(['title', title]);
  if (summary) tags.push(['summary', summary]);
  tags.push(...referenceTags(input.forks, 'fork'));
  tags.push(...referenceTags(input.defers, 'defer'));
  return {
    kind: WIKI_ARTICLE_KIND,
    content: input.content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

function parseReferenceTags(tags: string[][], marker: 'fork' | 'defer'): WikiReference[] {
  const out: WikiReference[] = [];
  for (const tag of tags) {
    if (out.length >= WIKI_MAX_REFERENCES) break;
    if (!Array.isArray(tag) || tag.length < 2) continue;
    if (tag[0] !== 'a' && tag[0] !== 'e') continue;
    if (!tag.slice(2).includes(marker)) continue;
    const relay = tag[2] && RELAY_RE.test(tag[2]) ? tag[2] : undefined;
    if (tag[0] === 'a') {
      const coord = parseWikiAddress(tag[1] || '');
      if (coord) out.push({ address: `${WIKI_ARTICLE_KIND}:${coord.pubkey}:${coord.d}`, ...(relay ? { relay } : {}) });
    } else if (typeof tag[1] === 'string' && HEX64.test(tag[1])) {
      out.push({ eventId: tag[1].toLowerCase(), ...(relay ? { relay } : {}) });
    }
  }
  return out;
}

export function parseWikiArticle(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedWikiArticle | null {
  if (event.kind !== WIKI_ARTICLE_KIND) return null;
  if (!Array.isArray(event.tags)) return null;
  if (typeof event.content !== 'string' || !event.content.trim() || event.content.length > WIKI_MAX_CONTENT) return null;
  const tags = event.tags.filter((t): t is string[] => Array.isArray(t) && t.every((v) => typeof v === 'string'));
  const d = normalizeWikiDTag(tags.find((t) => t[0] === 'd')?.[1] || '');
  if (!d || d.length > WIKI_MAX_D) return null;
  const rawTitle = tags.find((t) => t[0] === 'title')?.[1];
  const rawSummary = tags.find((t) => t[0] === 'summary')?.[1];
  const title = rawTitle?.replace(/[\r\n]+/g, ' ').trim().slice(0, WIKI_MAX_TITLE);
  const summary = rawSummary?.replace(/[\r\n]+/g, ' ').trim().slice(0, WIKI_MAX_SUMMARY);
  return {
    kind: WIKI_ARTICLE_KIND,
    d,
    title: title || d,
    summary: summary || '',
    content: event.content,
    forks: parseReferenceTags(tags, 'fork'),
    defers: parseReferenceTags(tags, 'defer'),
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && HEX64.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

// ── Redirects (kind 30819) ───────────────────────────────────────────

export interface WikiRedirectInput {
  d: string;
  target: { pubkey: string; d: string; kind?: number };
  relay?: string;
  content?: string;
  createdAt?: number;
}

export interface WikiRedirectEntry {
  pubkey: string;
  d: string;
  target: WikiCoordinate;
  createdAt: number;
  id?: string;
  relay?: string;
}

export interface ParsedWikiRedirect extends WikiRedirectEntry {
  kind: typeof WIKI_REDIRECT_KIND;
  content: string;
}

export function buildWikiRedirectTemplate(input: WikiRedirectInput): WikiTemplate {
  if (!input || typeof input !== 'object') throw new Error('Redirect input is required');
  const d = cleanDTag(input.d);
  const target = validCoordinate(input.target?.pubkey ?? '', input.target?.d ?? '');
  if (input.target.kind !== undefined && input.target.kind !== WIKI_ARTICLE_KIND) {
    throw new Error('Wiki redirects must target kind 30818');
  }
  const tags: string[][] = [['d', d]];
  const aTag = ['a', `${WIKI_ARTICLE_KIND}:${target.pubkey}:${target.d}`];
  if (input.relay !== undefined) {
    if (!RELAY_RE.test(input.relay.trim())) throw new Error('Redirect relay must be a ws(s) URL');
    aTag.push(input.relay.trim());
  }
  tags.push(aTag);
  const content = typeof input.content === 'string' ? input.content : '';
  if (content.length > 1024) throw new Error('Redirect content is too long');
  return {
    kind: WIKI_REDIRECT_KIND,
    content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseWikiRedirect(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedWikiRedirect | null {
  if (event.kind !== WIKI_REDIRECT_KIND) return null;
  if (!Array.isArray(event.tags)) return null;
  if (typeof event.content === 'string' && event.content.length > 1024) return null;
  const tags = event.tags.filter((t): t is string[] => Array.isArray(t) && t.every((v) => typeof v === 'string'));
  const d = normalizeWikiDTag(tags.find((t) => t[0] === 'd')?.[1] || '');
  if (!d || d.length > WIKI_MAX_D) return null;
  const aTag = tags.find((t) => t[0] === 'a' && typeof t[1] === 'string');
  const target = aTag ? parseWikiAddress(aTag[1]) : null;
  if (!target) return null;
  const pubkey = event.pubkey && HEX64.test(event.pubkey) ? event.pubkey.toLowerCase() : undefined;
  if (!pubkey) return null;
  const relay = aTag?.[2] && RELAY_RE.test(aTag[2]) ? aTag[2] : undefined;
  return {
    kind: WIKI_REDIRECT_KIND,
    pubkey,
    d,
    target,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
    ...(relay ? { relay } : {}),
    content: typeof event.content === 'string' ? event.content : '',
  };
}

export interface WikiResolution {
  target: WikiCoordinate | null;
  path: WikiCoordinate[];
  looped: boolean;
  hops: number;
}

/**
 * Resolve wiki redirects loop-safely, following newest redirect per
 * author+d coordinate. Returns target=null with looped=true on a cycle.
 */
export function resolveWikiRedirect(
  start: WikiCoordinate,
  redirects: Iterable<WikiRedirectEntry>,
  options?: { maxHops?: number },
): WikiResolution {
  if (!HEX64.test(start.pubkey)) throw new Error('Wiki pubkey must be 64 hex characters');
  const startD = normalizeWikiDTag(start.d);
  if (!startD) throw new Error('Wiki d tag is required');
  const maxHops = Math.max(1, Math.min(options?.maxHops ?? 8, 32));
  const newest = new Map<string, WikiRedirectEntry>();
  for (const redirect of redirects) {
    if (!HEX64.test(redirect.pubkey)) continue;
    const key = `${redirect.pubkey.toLowerCase()}:${redirect.d}`;
    const existing = newest.get(key);
    if (!existing || redirect.createdAt > existing.createdAt ||
      (redirect.createdAt === existing.createdAt && (redirect.id || '\uffff') < (existing.id || '\uffff'))) {
      newest.set(key, redirect);
    }
  }

  let current: WikiCoordinate = { pubkey: start.pubkey.toLowerCase(), d: startD };
  const path: WikiCoordinate[] = [current];
  const visited = new Set<string>([`${current.pubkey}:${current.d}`]);
  let hops = 0;

  while (hops < maxHops) {
    const redirect = newest.get(`${current.pubkey}:${current.d}`);
    if (!redirect) return { target: current, path, looped: false, hops };
    const next: WikiCoordinate = { pubkey: redirect.target.pubkey.toLowerCase(), d: redirect.target.d };
    const key = `${next.pubkey}:${next.d}`;
    if (visited.has(key)) {
      return { target: null, path, looped: true, hops: hops + 1 };
    }
    visited.add(key);
    path.push(next);
    current = next;
    hops += 1;
  }
  return { target: current, path, looped: false, hops };
}

export interface WikiPageRedirectPlan {
  /** Specific article coordinate to display, or null to fall back to generic d selection. */
  target: WikiCoordinate | null;
  path: WikiCoordinate[];
  looped: boolean;
  followed: boolean;
}

/**
 * Select and validate a wiki redirect for a page render:
 * - future-dated redirects are ignored;
 * - newest active redirect for the d tag wins (lowest id tie-break);
 * - a redirect chain is only followed when it resolves to an existing article;
 * - missing targets and loops fall back to normal selection for requestedD.
 */
export function resolveWikiRedirectForPage(params: {
  requestedD: string;
  routePubkey?: string;
  redirects: readonly WikiRedirectEntry[];
  nowSec: number;
  hasArticle: (coord: WikiCoordinate) => boolean;
}): WikiPageRedirectPlan {
  const requestedD = normalizeWikiDTag(params.requestedD || '');
  if (!requestedD) return { target: null, path: [], looped: false, followed: false };
  const active = params.redirects.filter((redirect) =>
    typeof redirect.createdAt === 'number'
    && Number.isFinite(redirect.createdAt)
    && redirect.createdAt <= params.nowSec
    && HEX64.test(redirect.pubkey));

  if (params.routePubkey) {
    const pubkey = params.routePubkey.toLowerCase();
    if (!HEX64.test(pubkey)) return { target: null, path: [], looped: false, followed: false };
    const start: WikiCoordinate = { pubkey, d: requestedD };
    const result = resolveWikiRedirect(start, active);
    if (!result.looped && result.target && result.path.length > 1 && params.hasArticle(result.target)) {
      return { target: result.target, path: result.path, looped: false, followed: true };
    }
    return { target: start, path: [start], looped: result.looped, followed: false };
  }

  const candidates = active.filter((redirect) => redirect.d === requestedD);
  if (candidates.length === 0) return { target: null, path: [], looped: false, followed: false };
  const newest = [...candidates].sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return (a.id || '\uffff').localeCompare(b.id || '\uffff');
  })[0];
  const start: WikiCoordinate = { pubkey: newest.pubkey.toLowerCase(), d: requestedD };
  const result = resolveWikiRedirect(start, active);
  if (!result.looped && result.target && result.path.length > 1 && params.hasArticle(result.target)) {
    return { target: result.target, path: result.path, looped: false, followed: true };
  }
  return { target: null, path: [], looped: result.looped, followed: false };
}

// ── Merge requests (kind 818) ────────────────────────────────────────

export interface WikiMergeRequestInput {
  destination: WikiCoordinate;
  sourceEventId: string;
  baseEventId?: string;
  content?: string;
  relay?: string;
  createdAt?: number;
}

export interface ParsedWikiMergeRequest {
  kind: typeof WIKI_MERGE_REQUEST_KIND;
  destination: WikiCoordinate;
  destinationAddress: string;
  destinationPubkey: string;
  baseEventId?: string;
  sourceEventId: string;
  content: string;
  relay?: string;
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export function buildWikiMergeRequestTemplate(input: WikiMergeRequestInput): WikiTemplate {
  if (!input || typeof input !== 'object') throw new Error('Merge request input is required');
  const destination = validCoordinate(input.destination?.pubkey ?? '', input.destination?.d ?? '');
  if (typeof input.sourceEventId !== 'string' || !HEX64.test(input.sourceEventId)) {
    throw new Error('Merge request source event id must be 64 hex characters');
  }
  if (input.baseEventId !== undefined && !HEX64.test(input.baseEventId)) {
    throw new Error('Merge request base event id must be 64 hex characters');
  }
  const content = typeof input.content === 'string' ? input.content : '';
  if (content.length > WIKI_MAX_MERGE_CONTENT) throw new Error('Merge request content is too long');
  let relay: string | undefined;
  if (input.relay !== undefined) {
    if (!RELAY_RE.test(input.relay.trim())) throw new Error('Merge request relay must be a ws(s) URL');
    relay = input.relay.trim();
  }
  const destinationAddress = `${WIKI_ARTICLE_KIND}:${destination.pubkey}:${destination.d}`;
  const tags: string[][] = [];
  tags.push(relay ? ['a', destinationAddress, relay] : ['a', destinationAddress]);
  if (input.baseEventId) tags.push(['e', input.baseEventId.toLowerCase(), relay ?? '']);
  tags.push(['p', destination.pubkey]);
  tags.push(['e', input.sourceEventId.toLowerCase(), relay ?? '', 'source']);
  return {
    kind: WIKI_MERGE_REQUEST_KIND,
    content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseWikiMergeRequest(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedWikiMergeRequest | null {
  if (event.kind !== WIKI_MERGE_REQUEST_KIND) return null;
  if (!Array.isArray(event.tags)) return null;
  if (typeof event.content === 'string' && event.content.length > WIKI_MAX_MERGE_CONTENT) return null;
  if (event.content !== undefined && typeof event.content !== 'string') return null;
  const tags = event.tags.filter((t): t is string[] => Array.isArray(t) && t.every((v) => typeof v === 'string'));
  const aTag = tags.find((t) => t[0] === 'a');
  if (!aTag || !aTag[1]) return null;
  const destination = parseWikiAddress(aTag[1]);
  if (!destination) return null;
  const pTag = tags.find((t) => t[0] === 'p' && typeof t[1] === 'string');
  if (!pTag || !HEX64.test(pTag[1]) || pTag[1].toLowerCase() !== destination.pubkey) return null;

  const eTags = tags.filter((t) => t[0] === 'e' && typeof t[1] === 'string' && HEX64.test(t[1]));
  const sourceTag = eTags.find((t) => t.slice(2).includes('source'));
  if (!sourceTag) return null;
  const sourceEventId = sourceTag[1].toLowerCase();
  const baseTag = eTags.find((t) => t !== sourceTag && (t[3] === undefined || t[3] !== 'source'));
  const relay = aTag[2] && RELAY_RE.test(aTag[2]) ? aTag[2] : undefined;
  const content = typeof event.content === 'string' ? event.content : '';
  return {
    kind: WIKI_MERGE_REQUEST_KIND,
    destination,
    destinationAddress: `${WIKI_ARTICLE_KIND}:${destination.pubkey}:${destination.d}`,
    destinationPubkey: destination.pubkey,
    ...(baseTag ? { baseEventId: baseTag[1].toLowerCase() } : {}),
    sourceEventId,
    content,
    ...(relay ? { relay } : {}),
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && HEX64.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

export function buildMergeRequestReactionTemplate(input: {
  mergeRequestId: string;
  mergeRequestAuthor: string;
  destinationAddress: string;
  accept: boolean;
  createdAt?: number;
}): { kind: 7; content: string; tags: string[][]; created_at: number } {
  if (!HEX64.test(input.mergeRequestId)) throw new Error('Merge request id must be 64 hex characters');
  if (!HEX64.test(input.mergeRequestAuthor)) throw new Error('Merge request author must be 64 hex characters');
  const dest = parseWikiAddress(input.destinationAddress);
  if (!dest) throw new Error('Destination must be a 30818:<pubkey>:<d> address');
  return {
    kind: 7,
    content: input.accept ? '+' : '-',
    tags: [
      ['e', input.mergeRequestId.toLowerCase()],
      ['a', `${WIKI_ARTICLE_KIND}:${dest.pubkey}:${dest.d}`],
      ['p', input.mergeRequestAuthor.toLowerCase()],
      ['k', String(WIKI_MERGE_REQUEST_KIND)],
    ],
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export type MergeRequestStatus = 'pending' | 'accepted' | 'rejected';

/** Only `+`/`-` reactions by the destination pubkey accept/reject a merge request. */
export function resolveMergeRequestStatus(
  destinationPubkey: string,
  mergeRequestId: string,
  reactions: ReadonlyArray<{
    kind?: number;
    pubkey?: string;
    content?: string;
    created_at?: number;
    tags?: string[][];
  }>,
): MergeRequestStatus {
  if (!HEX64.test(destinationPubkey) || !HEX64.test(mergeRequestId)) return 'pending';
  const destination = destinationPubkey.toLowerCase();
  const id = mergeRequestId.toLowerCase();
  let best: { createdAt: number; status: 'accepted' | 'rejected'; id: string } | null = null;
  for (const event of reactions) {
    if (event.kind !== 7) continue;
    if (!event.pubkey || event.pubkey.toLowerCase() !== destination) continue;
    if (!Array.isArray(event.tags)) continue;
    const tagsTarget = event.tags.some((t) => Array.isArray(t) && t[0] === 'e' && typeof t[1] === 'string' && t[1].toLowerCase() === id);
    if (!tagsTarget) continue;
    const marker = typeof event.content === 'string' ? event.content.trim() : '';
    if (marker !== '+' && marker !== '-') continue;
    const status = marker === '+' ? 'accepted' : 'rejected';
    const createdAt = typeof event.created_at === 'number' ? event.created_at : 0;
    const eventId = typeof (event as { id?: string }).id === 'string' ? (event as { id?: string }).id! : '';
    if (!best || createdAt > best.createdAt ||
      (createdAt === best.createdAt && (eventId || '\uffff') < (best.id || '\uffff'))) {
      best = { createdAt, status, id: eventId };
    }
  }
  return best ? best.status : 'pending';
}
