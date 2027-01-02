// NIP-22 Comments (kind 1111).
//
// Shared builder/parser used by forum threads (NIP-7D kind 11), git roots
// (NIP-34 1617/1618/1621) and NIP-22 comment threads. NIP-10 kind 1 reply
// publishing stays untouched in PostCard/NotePage.

export const COMMENT_KIND = 1111;
export const FORUM_THREAD_KIND = 11;
export const FORUM_MAX_TITLE = 200;
export const FORUM_MAX_CONTENT = 64 * 1024;

export const COMMENT_MAX_CONTENT = 64 * 1024;
const MAX_TAGS = 64;
const PARSE_MAX_TAGS = 256;
const MAX_EXTERNAL_ID = 500;

export interface ForumThreadInput {
  title: string;
  content: string;
  extraTags?: string[][];
  createdAt?: number;
}

export interface ParsedForumThread {
  kind: typeof FORUM_THREAD_KIND;
  title: string;
  content: string;
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export interface ForumThreadTemplate {
  kind: typeof FORUM_THREAD_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

function cleanForumTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.replace(/[\r\n]+/g, ' ').trim();
  if (!title || title.length > FORUM_MAX_TITLE) return null;
  return title;
}

export function getForumTitle(tags: readonly string[][] | undefined): string | null {
  if (!Array.isArray(tags)) return null;
  for (const tag of tags) {
    if (Array.isArray(tag) && tag[0] === 'title') {
      const title = cleanForumTitle(tag[1]);
      if (title) return title;
    }
  }
  return null;
}

export function buildForumThreadTemplate(input: ForumThreadInput): ForumThreadTemplate {
  if (!input || typeof input !== 'object') throw new Error('Forum thread input is required');
  const title = cleanForumTitle(input.title);
  if (!title) throw new Error(`Forum title is required (1-${FORUM_MAX_TITLE} chars)`);
  if (typeof input.content !== 'string' || !input.content.trim()) throw new Error('Forum content is required');
  if (input.content.length > FORUM_MAX_CONTENT) throw new Error('Forum content is too large');
  const tags: string[][] = [['title', title]];
  if (input.extraTags) {
    for (const tag of input.extraTags) {
      if (!Array.isArray(tag) || tag.length === 0 || !tag.every((v) => typeof v === 'string')) continue;
      tags.push(tag.slice(0, 16));
      if (tags.length >= MAX_TAGS) break;
    }
  }
  return {
    kind: FORUM_THREAD_KIND,
    content: input.content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseForumThread(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedForumThread | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== FORUM_THREAD_KIND || !Array.isArray(event.tags)) return null;
  if (typeof event.content !== 'string' || !event.content.trim() || event.content.length > FORUM_MAX_CONTENT) return null;
  const title = getForumTitle(event.tags);
  if (!title) return null;
  return {
    kind: FORUM_THREAD_KIND,
    title,
    content: event.content,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(typeof event.pubkey === 'string' && /^[0-9a-f]{64}$/i.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(typeof event.id === 'string' && /^[0-9a-f]{64}$/i.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

const HEX64 = /^[0-9a-f]{64}$/i;
const ADDRESS_RE = /^(\d+):([0-9a-f]{64}):([^\s]+)$/i;
const RELAY_RE = /^wss?:\/\/[^\s]+$/i;
const EXTERNAL_KIND_RE = /^[A-Za-z0-9._:+-]{1,128}$/;

export type CommentKind = number | string;

export interface CommentScope {
  /** Numeric event kind, or an external-id type string (e.g. podcast:item:guid). */
  kind: CommentKind;
  /** Author pubkey (hex). Optional only for external-id scopes. */
  author?: string;
  /** Event id for E/e tags. */
  eventId?: string;
  /** Addressable coordinate "kind:pubkey:identifier" for A/a tags. */
  address?: string;
  /** External id (NIP-73 style) for I/i tags. */
  externalId?: string;
  /** Optional relay hint. */
  relay?: string;
}

export interface CommentInput {
  content: string;
  root: CommentScope;
  /** Parent scope. Defaults to root (top-level / flat root reply). */
  parent?: CommentScope;
  extraTags?: string[][];
  createdAt?: number;
}

export interface ParsedComment {
  kind: typeof COMMENT_KIND;
  content: string;
  root: CommentScope;
  parent: CommentScope;
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export interface CommentTemplate {
  kind: typeof COMMENT_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface Nip22RootInfo {
  kind: CommentKind;
  eventId?: string;
  address?: string;
  externalId?: string;
  author?: string;
}

function validKind(kind: unknown): kind is number {
  return typeof kind === 'number' && Number.isInteger(kind) && kind >= 0;
}

function validPubkey(value: unknown): value is string {
  return typeof value === 'string' && HEX64.test(value);
}

function validEventId(value: unknown): value is string {
  return typeof value === 'string' && HEX64.test(value);
}

function validRelay(value: unknown): value is string {
  return typeof value === 'string' && RELAY_RE.test(value.trim());
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function normalizeCommentKind(value: unknown): CommentKind | null {
  if (typeof value === 'number') return validKind(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || hasControlChars(trimmed)) return null;
  if (/^\d+$/.test(trimmed)) {
    const kind = Number(trimmed);
    return Number.isSafeInteger(kind) && kind >= 0 ? kind : null;
  }
  return EXTERNAL_KIND_RE.test(trimmed) ? trimmed : null;
}

function normalizeExternalId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_EXTERNAL_ID || hasControlChars(trimmed)) return null;
  return trimmed;
}

function normalizeAddress(value: string): string | null {
  const match = ADDRESS_RE.exec(value.trim());
  if (!match) return null;
  const kind = Number(match[1]);
  if (!Number.isSafeInteger(kind) || kind < 0) return null;
  return `${kind}:${match[2].toLowerCase()}:${match[3]}`;
}

function sanitizeTags(tags: unknown): string[][] {
  if (!Array.isArray(tags)) return [];
  const out: string[][] = [];
  for (const tag of tags) {
    if (out.length >= PARSE_MAX_TAGS) break;
    if (!Array.isArray(tag) || tag.length === 0) continue;
    if (!tag.every((v) => typeof v === 'string')) continue;
    out.push(tag as string[]);
  }
  return out;
}

function cleanScope(scope: CommentScope, label: string): CommentScope {
  if (!scope || typeof scope !== 'object') throw new Error(`${label} scope is required`);
  const kind = normalizeCommentKind(scope.kind);
  if (kind === null) throw new Error(`${label} kind must be a non-negative integer or external-id type`);

  let author: string | undefined;
  if (scope.author !== undefined) {
    if (!validPubkey(scope.author)) throw new Error(`${label} author must be 64 hex characters`);
    author = scope.author.toLowerCase();
  }

  const eventId = scope.eventId !== undefined ? scope.eventId.trim().toLowerCase() : undefined;
  if (eventId !== undefined && !validEventId(eventId)) {
    throw new Error(`${label} event id must be 64 hex characters`);
  }
  const address = scope.address !== undefined ? normalizeAddress(scope.address) : undefined;
  if (scope.address !== undefined && !address) {
    throw new Error(`${label} address must be kind:pubkey:identifier`);
  }
  let externalId: string | undefined;
  if (scope.externalId !== undefined) {
    const normalized = normalizeExternalId(scope.externalId);
    if (!normalized) throw new Error(`${label} external id is invalid`);
    externalId = normalized;
  }
  if (!eventId && !address && !externalId) {
    throw new Error(`${label} needs an event id, address or external id`);
  }
  if (!author && !externalId) {
    throw new Error(`${label} author is required for event/address scopes`);
  }
  if (typeof kind === 'string' && !externalId) {
    throw new Error(`${label} external kind requires an external id`);
  }
  const relay = scope.relay?.trim();
  if (relay && !validRelay(relay)) throw new Error(`${label} relay must be a ws(s) URL`);
  return {
    kind,
    ...(author ? { author } : {}),
    ...(eventId ? { eventId } : {}),
    ...(address ? { address } : {}),
    ...(externalId ? { externalId } : {}),
    ...(relay ? { relay } : {}),
  };
}

/**
 * Build the tag list for a NIP-22 kind 1111 comment.
 * Uppercase K/A/E/I/P describe the root; lowercase k/a/e/i/p describe the parent.
 */
export function buildCommentTags(input: Omit<CommentInput, 'content' | 'createdAt'>): string[][] {
  const root = cleanScope(input.root, 'Root');
  const parent = cleanScope(input.parent ?? input.root, 'Parent');
  const rootRelay = root.relay ?? '';
  const parentRelay = parent.relay ?? '';

  const tags: string[][] = [];
  tags.push(['K', String(root.kind)]);
  if (root.address) tags.push(['A', root.address, ...(root.relay ? [root.relay] : [])]);
  if (root.eventId) tags.push(['E', root.eventId, rootRelay, root.author || '']);
  if (root.externalId) tags.push(['I', root.externalId]);
  if (root.author) tags.push(['P', root.author]);

  tags.push(['k', String(parent.kind)]);
  if (parent.address) tags.push(['a', parent.address, ...(parent.relay ? [parent.relay] : [])]);
  if (parent.eventId) tags.push(['e', parent.eventId, parentRelay, parent.author || '']);
  if (parent.externalId) tags.push(['i', parent.externalId]);
  if (parent.author) tags.push(['p', parent.author]);

  if (input.extraTags) {
    if (!Array.isArray(input.extraTags)) throw new Error('extraTags must be an array');
    for (const tag of input.extraTags) {
      if (!Array.isArray(tag) || tag.length === 0 || !tag.every((v) => typeof v === 'string')) continue;
      if (['K', 'A', 'E', 'I', 'P', 'k', 'a', 'e', 'i'].includes(tag[0])) continue;
      tags.push(tag.slice(0, 16));
    }
  }
  if (tags.length > MAX_TAGS) throw new Error('Too many comment tags');
  return tags;
}

export function buildCommentTemplate(input: CommentInput): CommentTemplate {
  if (!input || typeof input !== 'object') throw new Error('Comment input is required');
  if (typeof input.content !== 'string' || !input.content.trim()) {
    throw new Error('Comment content is required');
  }
  if (input.content.length > COMMENT_MAX_CONTENT) {
    throw new Error('Comment content is too large');
  }
  return {
    kind: COMMENT_KIND,
    content: input.content,
    tags: buildCommentTags(input),
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

function parseKind(value: string | undefined): CommentKind | null {
  return normalizeCommentKind(value);
}

function parseAddrTag(tag: string[]): { address: string; relay?: string } | null {
  if (!tag[1]) return null;
  const address = normalizeAddress(tag[1]);
  if (!address) return null;
  const relay = tag[2] && validRelay(tag[2]) ? tag[2] : undefined;
  return { address, ...(relay ? { relay } : {}) };
}

function parseEventTag(tag: string[], expectedAuthor?: string): { eventId: string; author?: string; relay?: string } | null {
  if (!tag[1] || !validEventId(tag[1])) return null;
  const relay = tag[2] && validRelay(tag[2]) ? tag[2] : undefined;
  const author = tag[3] && validPubkey(tag[3]) ? tag[3].toLowerCase() : expectedAuthor;
  return { eventId: tag[1].toLowerCase(), ...(author ? { author } : {}), ...(relay ? { relay } : {}) };
}

function parseExternalTag(tag: string[] | undefined): string | undefined {
  if (!tag || typeof tag[1] !== 'string') return undefined;
  return normalizeExternalId(tag[1]) || undefined;
}

export function parseComment(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedComment | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== COMMENT_KIND) return null;
  if (typeof event.content !== 'string' || event.content.length > COMMENT_MAX_CONTENT) return null;
  if (!Array.isArray(event.tags)) return null;

  const tags = sanitizeTags(event.tags);
  const find = (name: string) => tags.find((t) => t[0] === name);

  const rootKind = parseKind(find('K')?.[1]);
  if (rootKind === null) return null;
  const rootAuthorTag = find('P')?.[1];
  const rootAuthor = rootAuthorTag && validPubkey(rootAuthorTag) ? rootAuthorTag.toLowerCase() : undefined;
  const rootEvent = find('E') ? parseEventTag(find('E')!, rootAuthor) : null;
  const rootAddr = find('A') ? parseAddrTag(find('A')!) : null;
  const rootExternalId = parseExternalTag(find('I'));
  if (!rootEvent && !rootAddr && !rootExternalId) return null;
  if (!rootExternalId && !rootAuthor) return null;
  if (typeof rootKind === 'string' && !rootExternalId) return null;
  const root: CommentScope = {
    kind: rootKind,
    ...(rootAuthor ? { author: rootAuthor } : {}),
    ...(rootEvent?.eventId ? { eventId: rootEvent.eventId } : {}),
    ...(rootEvent?.relay ? { relay: rootEvent.relay } : {}),
    ...(rootAddr?.address ? { address: rootAddr.address } : {}),
    ...(rootAddr?.relay && !rootEvent?.relay ? { relay: rootAddr.relay } : {}),
    ...(rootExternalId ? { externalId: rootExternalId } : {}),
  };

  const parentKind = parseKind(find('k')?.[1]);
  if (parentKind === null) return null;
  const parentAuthorTag = find('p')?.[1];
  const parentAuthor = parentAuthorTag && validPubkey(parentAuthorTag) ? parentAuthorTag.toLowerCase() : undefined;
  const parentEvent = find('e') ? parseEventTag(find('e')!, parentAuthor) : null;
  const parentAddr = find('a') ? parseAddrTag(find('a')!) : null;
  const parentExternalId = parseExternalTag(find('i'));
  if (!parentEvent && !parentAddr && !parentExternalId) return null;
  if (!parentExternalId && !parentAuthor) return null;
  if (typeof parentKind === 'string' && !parentExternalId) return null;
  const parent: CommentScope = {
    kind: parentKind,
    ...(parentAuthor ? { author: parentAuthor } : {}),
    ...(parentEvent?.eventId ? { eventId: parentEvent.eventId } : {}),
    ...(parentEvent?.relay ? { relay: parentEvent.relay } : {}),
    ...(parentAddr?.address ? { address: parentAddr.address } : {}),
    ...(parentAddr?.relay && !parentEvent?.relay ? { relay: parentAddr.relay } : {}),
    ...(parentExternalId ? { externalId: parentExternalId } : {}),
  };

  return {
    kind: COMMENT_KIND,
    content: event.content,
    root,
    parent,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && validPubkey(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && validEventId(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

/** Extract root (uppercase) and parent (lowercase) info from any NIP-22 event. */
export function getNip22RootAndParent(event: {
  kind?: number;
  tags?: string[][];
  pubkey?: string;
}): {
  root: Nip22RootInfo;
  parent: { kind: CommentKind; eventId?: string; address?: string; externalId?: string; author?: string };
} | null {
  if (!event || event.kind !== COMMENT_KIND || !Array.isArray(event.tags)) return null;
  const parsed = parseComment({ kind: event.kind, content: ' ', tags: event.tags, pubkey: event.pubkey });
  if (!parsed) return null;
  const root: Nip22RootInfo = {
    kind: parsed.root.kind,
    ...(parsed.root.author ? { author: parsed.root.author } : {}),
    ...(parsed.root.eventId ? { eventId: parsed.root.eventId } : {}),
    ...(parsed.root.address ? { address: parsed.root.address } : {}),
    ...(parsed.root.externalId ? { externalId: parsed.root.externalId } : {}),
  };
  return {
    root,
    parent: {
      kind: parsed.parent.kind,
      ...(parsed.parent.author ? { author: parsed.parent.author } : {}),
      ...(parsed.parent.eventId ? { eventId: parsed.parent.eventId } : {}),
      ...(parsed.parent.address ? { address: parsed.parent.address } : {}),
      ...(parsed.parent.externalId ? { externalId: parsed.parent.externalId } : {}),
    },
  };
}

/**
 * For a kind 1111 comment, return the parent event id and root event id when
 * the tags are event-based (used for thread tree construction).
 */
export function getCommentParentIds(event: { kind?: number; tags?: string[][] }): {
  parentEventId?: string;
  parentKind?: number;
  parentAuthor?: string;
  rootEventId?: string;
  rootKind?: number;
  rootAuthor?: string;
} | null {
  if (!event || event.kind !== COMMENT_KIND || !Array.isArray(event.tags)) return null;
  const tags = sanitizeTags(event.tags);
  const find = (name: string) => tags.find((t) => t[0] === name);
  const e = find('e');
  const k = find('k')?.[1];
  const p = find('p')?.[1];
  if (!e || !validEventId(e[1])) return null;
  const parentKind = parseKind(k);
  if (typeof parentKind !== 'number') return null;
  const parentAuthor = p && validPubkey(p) ? p.toLowerCase() : (e[3] && validPubkey(e[3]) ? e[3].toLowerCase() : undefined);
  const E = find('E');
  const K = find('K')?.[1];
  const P = find('P')?.[1];
  const rootKind = parseKind(K);
  return {
    parentEventId: e[1].toLowerCase(),
    parentKind,
    ...(parentAuthor ? { parentAuthor } : {}),
    ...(E && validEventId(E[1]) ? { rootEventId: E[1].toLowerCase() } : {}),
    ...(typeof rootKind === 'number' ? { rootKind } : {}),
    ...(P && validPubkey(P) ? { rootAuthor: P.toLowerCase() } : {}),
  };
}

/** Kinds whose replies are published as NIP-22 kind 1111 instead of NIP-10. */
export const NIP22_ROOT_KINDS: ReadonlySet<number> = new Set([
  11,    // NIP-7D forum thread
  1617,  // NIP-34 patch
  1618,  // NIP-34 pull request
  1619,  // NIP-34 PR update
  1621,  // NIP-34 issue
]);

export function isNip22ReplyTarget(kind: number | undefined): boolean {
  return kind === COMMENT_KIND || (typeof kind === 'number' && NIP22_ROOT_KINDS.has(kind));
}

/**
 * Whether an event can be replied to with a valid NIP-22 kind 1111 template.
 * Kind 1111 targets must parse as valid NIP-22 comments; callers fall back to
 * NIP-10 when this returns false.
 */
export function isNip22ReplyTargetEvent(target: {
  id?: string;
  kind?: number;
  pubkey?: string;
  tags?: string[][];
}): boolean {
  if (!target || typeof target.id !== 'string' || !validEventId(target.id)) return false;
  if (typeof target.pubkey !== 'string' || !validPubkey(target.pubkey)) return false;
  if (target.kind === COMMENT_KIND) {
    return parseComment({
      kind: target.kind,
      content: ' ',
      tags: target.tags,
      pubkey: target.pubkey,
    }) !== null;
  }
  return typeof target.kind === 'number' && NIP22_ROOT_KINDS.has(target.kind);
}

/**
 * Build a kind 1111 reply to an existing event.
 *  - kind 1111 target: keep its root (event, address or external id), parent is the target comment.
 *  - kind 11 / git root: flat reply to the root (NIP-7D).
 */
export function buildReplyToEventTemplate(
  target: { id: string; kind: number; pubkey: string; tags?: string[][] },
  content: string,
  options?: { extraTags?: string[][]; createdAt?: number },
): CommentTemplate {
  if (!target || typeof target !== 'object') throw new Error('Target event is required');
  if (!validEventId(target.id)) throw new Error('Target event id must be 64 hex characters');
  if (!validKind(target.kind)) throw new Error('Target kind must be a non-negative integer');
  if (!validPubkey(target.pubkey)) throw new Error('Target pubkey must be 64 hex characters');

  const targetScope: CommentScope = {
    kind: target.kind,
    author: target.pubkey.toLowerCase(),
    eventId: target.id.toLowerCase(),
  };

  if (target.kind === COMMENT_KIND) {
    const info = getNip22RootAndParent(target);
    if (!info) throw new Error('Parent is not a valid NIP-22 comment');
    const root: CommentScope = {
      kind: info.root.kind,
      ...(info.root.author ? { author: info.root.author } : {}),
      ...(info.root.eventId ? { eventId: info.root.eventId } : {}),
      ...(info.root.address ? { address: info.root.address } : {}),
      ...(info.root.externalId ? { externalId: info.root.externalId } : {}),
    };
    return buildCommentTemplate({
      content,
      root,
      parent: targetScope,
      extraTags: options?.extraTags,
      createdAt: options?.createdAt,
    });
  }

  return buildCommentTemplate({
    content,
    root: targetScope,
    parent: targetScope,
    extraTags: options?.extraTags,
    createdAt: options?.createdAt,
  });
}

/** Build the standard NIP-25 reaction that accepts/rejects a merge request. */
export function buildCommentReactionTemplate(
  target: { id: string; pubkey: string },
  author: string,
  content: '+' | '-',
  createdAt?: number,
): { kind: 7; content: string; tags: string[][]; created_at: number } {
  if (!validEventId(target.id) || !validPubkey(target.pubkey) || !validPubkey(author)) {
    throw new Error('Invalid reaction target');
  }
  return {
    kind: 7,
    content,
    tags: [
      ['e', target.id.toLowerCase()],
      ['p', target.pubkey.toLowerCase()],
      ['k', String(COMMENT_KIND)],
    ],
    created_at: createdAt ?? Math.floor(Date.now() / 1000),
  };
}
