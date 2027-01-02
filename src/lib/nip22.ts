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
  if (event.kind !== FORUM_THREAD_KIND || !Array.isArray(event.tags)) return null;
  if (typeof event.content !== 'string' || !event.content.trim() || event.content.length > FORUM_MAX_CONTENT) return null;
  const title = getForumTitle(event.tags);
  if (!title) return null;
  return {
    kind: FORUM_THREAD_KIND,
    title,
    content: event.content,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && /^[0-9a-f]{64}$/i.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && /^[0-9a-f]{64}$/i.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

const HEX64 = /^[0-9a-f]{64}$/i;
const ADDRESS_RE = /^(\d+):([0-9a-f]{64}):([^\s]+)$/i;
const RELAY_RE = /^wss?:\/\/[^\s]+$/i;

export interface CommentScope {
  kind: number;
  /** Root/parent author pubkey (hex). */
  author: string;
  /** Event id for E/e tags. */
  eventId?: string;
  /** Addressable coordinate "kind:pubkey:identifier" for A/a tags. */
  address?: string;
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
  kind: number;
  eventId?: string;
  address?: string;
  author: string;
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

function normalizeAddress(value: string): string | null {
  const match = ADDRESS_RE.exec(value.trim());
  if (!match) return null;
  const kind = Number(match[1]);
  if (!Number.isSafeInteger(kind) || kind < 0) return null;
  return `${kind}:${match[2].toLowerCase()}:${match[3]}`;
}

function cleanScope(scope: CommentScope, label: string): CommentScope {
  if (!scope || typeof scope !== 'object') throw new Error(`${label} scope is required`);
  if (!validKind(scope.kind)) throw new Error(`${label} kind must be a non-negative integer`);
  if (!validPubkey(scope.author)) throw new Error(`${label} author must be 64 hex characters`);
  const eventId = scope.eventId !== undefined ? scope.eventId.trim().toLowerCase() : undefined;
  if (eventId !== undefined && !validEventId(eventId)) {
    throw new Error(`${label} event id must be 64 hex characters`);
  }
  const address = scope.address !== undefined ? normalizeAddress(scope.address) : undefined;
  if (scope.address !== undefined && !address) {
    throw new Error(`${label} address must be kind:pubkey:identifier`);
  }
  if (!eventId && !address) throw new Error(`${label} needs an event id or address`);
  const relay = scope.relay?.trim();
  if (relay && !validRelay(relay)) throw new Error(`${label} relay must be a ws(s) URL`);
  return {
    kind: scope.kind,
    author: scope.author.toLowerCase(),
    ...(eventId ? { eventId } : {}),
    ...(address ? { address } : {}),
    ...(relay ? { relay } : {}),
  };
}

/**
 * Build the tag list for a NIP-22 kind 1111 comment.
 * Uppercase K/A/E/P describe the root; lowercase k/a/e/p describe the parent.
 */
export function buildCommentTags(input: Omit<CommentInput, 'content' | 'createdAt'>): string[][] {
  const root = cleanScope(input.root, 'Root');
  const parent = cleanScope(input.parent ?? input.root, 'Parent');
  const rootRelay = root.relay ?? '';
  const parentRelay = parent.relay ?? '';

  const tags: string[][] = [];
  tags.push(['K', String(root.kind)]);
  if (root.address) tags.push(['A', root.address, ...(root.relay ? [root.relay] : [])]);
  if (root.eventId) tags.push(['E', root.eventId, rootRelay, root.author]);
  tags.push(['P', root.author]);

  tags.push(['k', String(parent.kind)]);
  if (parent.address) tags.push(['a', parent.address, ...(parent.relay ? [parent.relay] : [])]);
  if (parent.eventId) tags.push(['e', parent.eventId, parentRelay, parent.author]);
  tags.push(['p', parent.author]);

  if (input.extraTags) {
    if (!Array.isArray(input.extraTags)) throw new Error('extraTags must be an array');
    for (const tag of input.extraTags) {
      if (!Array.isArray(tag) || tag.length === 0 || !tag.every((v) => typeof v === 'string')) continue;
      if (['K', 'A', 'E', 'P', 'k', 'a', 'e'].includes(tag[0])) continue;
      tags.push(tag.slice(0, 16));
    }
  }
  if (tags.length > MAX_TAGS) throw new Error('Too many comment tags');
  return tags;
}

export function buildCommentTemplate(input: CommentInput): CommentTemplate {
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

function parseKind(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const kind = Number(value);
  return Number.isInteger(kind) && kind >= 0 ? kind : null;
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

export function parseComment(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedComment | null {
  if (event.kind !== COMMENT_KIND) return null;
  if (typeof event.content !== 'string' || event.content.length > COMMENT_MAX_CONTENT) return null;
  if (!Array.isArray(event.tags)) return null;

  const tags = event.tags.filter((t): t is string[] => Array.isArray(t) && t.every((v) => typeof v === 'string'));
  const find = (name: string) => tags.find((t) => t[0] === name);

  const rootKind = parseKind(find('K')?.[1]);
  const rootAuthorTag = find('P')?.[1];
  const rootAuthor = rootAuthorTag && validPubkey(rootAuthorTag) ? rootAuthorTag.toLowerCase() : null;
  if (rootKind === null || !rootAuthor) return null;
  const rootEvent = find('E') ? parseEventTag(find('E')!, rootAuthor) : null;
  const rootAddr = find('A') ? parseAddrTag(find('A')!) : null;
  if (!rootEvent && !rootAddr) return null;
  const root: CommentScope = {
    kind: rootKind,
    author: rootAuthor,
    ...(rootEvent?.eventId ? { eventId: rootEvent.eventId } : {}),
    ...(rootEvent?.relay ? { relay: rootEvent.relay } : {}),
    ...(rootAddr?.address ? { address: rootAddr.address } : {}),
    ...(rootAddr?.relay && !rootEvent?.relay ? { relay: rootAddr.relay } : {}),
  };

  const parentKind = parseKind(find('k')?.[1]);
  const parentAuthorTag = find('p')?.[1];
  const parentAuthor = parentAuthorTag && validPubkey(parentAuthorTag) ? parentAuthorTag.toLowerCase() : null;
  if (parentKind === null || !parentAuthor) return null;
  const parentEvent = find('e') ? parseEventTag(find('e')!, parentAuthor) : null;
  const parentAddr = find('a') ? parseAddrTag(find('a')!) : null;
  if (!parentEvent && !parentAddr) return null;
  const parent: CommentScope = {
    kind: parentKind,
    author: parentAuthor,
    ...(parentEvent?.eventId ? { eventId: parentEvent.eventId } : {}),
    ...(parentEvent?.relay ? { relay: parentEvent.relay } : {}),
    ...(parentAddr?.address ? { address: parentAddr.address } : {}),
    ...(parentAddr?.relay && !parentEvent?.relay ? { relay: parentAddr.relay } : {}),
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
}): { root: Nip22RootInfo; parent: { kind: number; eventId?: string; address?: string; author: string } } | null {
  if (event.kind !== COMMENT_KIND || !Array.isArray(event.tags)) return null;
  const parsed = parseComment({ kind: event.kind, content: ' ', tags: event.tags, pubkey: event.pubkey });
  if (!parsed) return null;
  const root: Nip22RootInfo = {
    kind: parsed.root.kind,
    author: parsed.root.author,
    ...(parsed.root.eventId ? { eventId: parsed.root.eventId } : {}),
    ...(parsed.root.address ? { address: parsed.root.address } : {}),
  };
  return {
    root,
    parent: {
      kind: parsed.parent.kind,
      author: parsed.parent.author,
      ...(parsed.parent.eventId ? { eventId: parsed.parent.eventId } : {}),
      ...(parsed.parent.address ? { address: parsed.parent.address } : {}),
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
  if (event.kind !== COMMENT_KIND || !Array.isArray(event.tags)) return null;
  const tags = event.tags;
  const find = (name: string) => tags.find((t) => Array.isArray(t) && t[0] === name);
  const e = find('e');
  const k = find('k')?.[1];
  const p = find('p')?.[1];
  if (!e || !validEventId(e[1])) return null;
  const parentKind = parseKind(k);
  if (parentKind === null) return null;
  const parentAuthor = p && validPubkey(p) ? p.toLowerCase() : (e[3] && validPubkey(e[3]) ? e[3].toLowerCase() : undefined);
  const E = find('E');
  const K = find('K')?.[1];
  const P = find('P')?.[1];
  return {
    parentEventId: e[1].toLowerCase(),
    parentKind,
    ...(parentAuthor ? { parentAuthor } : {}),
    ...(E && validEventId(E[1]) ? { rootEventId: E[1].toLowerCase() } : {}),
    ...(parseKind(K) !== null ? { rootKind: parseKind(K)! } : {}),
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
 * Build a kind 1111 reply to an existing event.
 *  - kind 1111 target: keep its root, parent is the target comment.
 *  - kind 11 / git root: flat reply to the root (NIP-7D).
 */
export function buildReplyToEventTemplate(
  target: { id: string; kind: number; pubkey: string; tags?: string[][] },
  content: string,
  options?: { extraTags?: string[][]; createdAt?: number },
): CommentTemplate {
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
      author: info.root.author,
      ...(info.root.eventId ? { eventId: info.root.eventId } : {}),
      ...(info.root.address ? { address: info.root.address } : {}),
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
