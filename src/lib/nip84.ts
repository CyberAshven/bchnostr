// NIP-84 Highlights (kind 9802).

export const HIGHLIGHT_KIND = 9802;

export interface HighlightAuthor {
  pubkey: string;
  relay?: string;
  role?: 'author' | 'editor' | string;
}

export interface HighlightSource {
  eventId?: string;
  eventRelay?: string;
  address?: string;
  externalId?: string;
  url?: string;
}

export interface HighlightInput {
  content: string;
  source?: HighlightSource;
  authors?: HighlightAuthor[];
  context?: string;
  comment?: string;
  commentMentions?: HighlightAuthor[];
  commentUrls?: string[];
  createdAt?: number;
}

export interface HighlightTemplate {
  kind: typeof HIGHLIGHT_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface ParsedHighlight {
  content: string;
  source: HighlightSource;
  authors: HighlightAuthor[];
  context?: string;
  comment?: string;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function authorTag(author: HighlightAuthor, mention = false): string[] | null {
  if (!/^[0-9a-f]{64}$/i.test(author.pubkey)) return null;
  const tag = ['p', author.pubkey.toLowerCase(), author.relay || ''];
  if (mention) tag.push('mention');
  else if (author.role) tag.push(author.role);
  return tag;
}

export function buildHighlightTemplate(input: HighlightInput): HighlightTemplate {
  if (!Array.isArray(input.authors) && input.authors !== undefined) throw new Error('Authors must be an array');
  const tags: string[][] = [];

  if (input.source?.eventId) {
    if (!/^[0-9a-f]{64}$/i.test(input.source.eventId)) throw new Error('Source event id must be 64 hex characters');
    if (input.source.eventRelay) tags.push(['e', input.source.eventId.toLowerCase(), input.source.eventRelay]);
    else tags.push(['e', input.source.eventId.toLowerCase()]);
  }
  if (input.source?.address) tags.push(['a', input.source.address, ...(input.source.eventRelay ? [input.source.eventRelay] : [])]);
  if (input.source?.externalId) tags.push(['i', input.source.externalId]);
  if (input.source?.url) {
    if (!isHttpUrl(input.source.url)) throw new Error('Highlight source URL must be http(s)');
    tags.push(['r', input.source.url, 'source']);
  }

  for (const author of input.authors || []) {
    const tag = authorTag(author);
    if (tag) tags.push(tag);
  }
  if (input.context?.trim()) tags.push(['context', input.context.trim()]);
  if (input.comment?.trim()) {
    tags.push(['comment', input.comment.trim()]);
    for (const mention of input.commentMentions || []) {
      const tag = authorTag(mention, true);
      if (tag) tags.push(tag);
    }
    for (const url of input.commentUrls || []) {
      if (isHttpUrl(url)) tags.push(['r', url, 'mention']);
    }
  }

  return {
    kind: HIGHLIGHT_KIND,
    content: input.content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseHighlight(event: { kind?: number; content?: string; tags?: string[][] }): ParsedHighlight | null {
  if (event.kind !== HIGHLIGHT_KIND || typeof event.content !== 'string' || !Array.isArray(event.tags)) return null;
  const source: HighlightSource = {};
  const authors: HighlightAuthor[] = [];
  let context: string | undefined;
  let comment: string | undefined;

  for (const tag of event.tags) {
    if (!Array.isArray(tag)) continue;
    switch (tag[0]) {
      case 'e':
        if (tag[1] && /^[0-9a-f]{64}$/i.test(tag[1])) {
          source.eventId = tag[1].toLowerCase();
          if (tag[2]) source.eventRelay = tag[2];
        }
        break;
      case 'a':
        if (tag[1]) {
          source.address = tag[1];
          if (tag[2] && !source.eventRelay) source.eventRelay = tag[2];
        }
        break;
      case 'i':
        if (tag[1]) source.externalId = tag[1];
        break;
      case 'r':
        if (tag[1] && isHttpUrl(tag[1]) && tag[2] === 'source') source.url = tag[1];
        break;
      case 'p':
        if (tag[1] && /^[0-9a-f]{64}$/i.test(tag[1]) && tag[3] !== 'mention') {
          authors.push({
            pubkey: tag[1].toLowerCase(),
            ...(tag[2] ? { relay: tag[2] } : {}),
            ...(tag[3] ? { role: tag[3] } : {}),
          });
        }
        break;
      case 'context':
        if (tag[1]) context = tag[1];
        break;
      case 'comment':
        if (tag[1]) comment = tag[1];
        break;
    }
  }
  return {
    content: event.content,
    source,
    authors,
    ...(context ? { context } : {}),
    ...(comment ? { comment } : {}),
  };
}

export function highlightSourceLabel(source: HighlightSource): string {
  if (source.url) return source.url;
  if (source.address) return source.address;
  if (source.externalId) return source.externalId;
  if (source.eventId) return source.eventId;
  return 'unknown source';
}
