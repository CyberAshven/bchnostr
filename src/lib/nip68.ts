// NIP-68 Picture-first feeds (kind 20 events).

export const PICTURE_KIND = 20;

export const PICTURE_MIME_TYPES = [
  'image/apng',
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type PictureMimeType = (typeof PICTURE_MIME_TYPES)[number];

export interface PictureImage {
  url: string;
  mime: PictureMimeType;
  alt?: string;
  hash?: string;
  fallback?: string[];
  dim?: string;
  thumbhash?: string;
  blurhash?: string;
  annotateUsers?: string[];
}

export interface PictureEventInput {
  title?: string;
  description: string;
  images: PictureImage[];
  contentWarning?: string;
  hashtags?: string[];
  taggedPubkeys?: string[];
  location?: string;
  geohash?: string;
  language?: string;
  createdAt?: number;
}

export interface PictureEventTemplate {
  kind: typeof PICTURE_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface ParsedPictureEvent {
  title?: string;
  description: string;
  images: PictureImage[];
  contentWarning?: string;
  hashtags: string[];
  pubkeys: string[];
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function isAllowedMime(value: string): value is PictureMimeType {
  return (PICTURE_MIME_TYPES as readonly string[]).includes(value);
}

export function buildImetaTag(image: PictureImage): string[] {
  if (!isHttpUrl(image.url)) throw new Error('Picture URL must be http(s)');
  if (!isAllowedMime(image.mime)) throw new Error(`Unsupported picture MIME type: ${image.mime}`);
  if (image.hash && !/^[0-9a-f]{64}$/i.test(image.hash)) throw new Error('Invalid SHA-256 hash');
  const tag = ['imeta', `url ${image.url}`, `m ${image.mime}`];
  if (image.alt) tag.push(`alt ${image.alt.replace(/[\r\n]+/g, ' ').trim()}`);
  if (image.hash) tag.push(`x ${image.hash.toLowerCase()}`);
  if (image.dim && /^\d+x\d+$/.test(image.dim)) tag.push(`dim ${image.dim}`);
  if (image.thumbhash) tag.push(`thumbhash ${image.thumbhash}`);
  if (image.blurhash) tag.push(`blurhash ${image.blurhash}`);
  for (const fallback of image.fallback || []) {
    if (isHttpUrl(fallback)) tag.push(`fallback ${fallback}`);
  }
  for (const annotation of image.annotateUsers || []) {
    if (/^[0-9a-f]{64}:\d+(?:\.\d+)?:\d+(?:\.\d+)?$/i.test(annotation)) {
      tag.push(`annotate-user ${annotation.toLowerCase()}`);
    }
  }
  return tag;
}

export function buildPictureEventTemplate(input: PictureEventInput): PictureEventTemplate {
  if (!input.images || input.images.length === 0) throw new Error('A picture event needs at least one image');
  const tags: string[][] = [];
  if (input.title?.trim()) tags.push(['title', input.title.trim().slice(0, 200)]);
  for (const image of input.images) tags.push(buildImetaTag(image));
  for (const mime of [...new Set(input.images.map((img) => img.mime))]) tags.push(['m', mime]);
  for (const hash of [...new Set(input.images.map((img) => img.hash?.toLowerCase()).filter((h): h is string => !!h))]) {
    tags.push(['x', hash]);
  }
  if (input.contentWarning !== undefined) {
    tags.push(input.contentWarning.trim() ? ['content-warning', input.contentWarning.trim()] : ['content-warning']);
  }
  for (const pubkey of input.taggedPubkeys || []) {
    if (/^[0-9a-f]{64}$/i.test(pubkey)) tags.push(['p', pubkey.toLowerCase()]);
  }
  for (const hashtag of input.hashtags || []) {
    const clean = hashtag.replace(/^#/, '').trim().toLowerCase();
    if (clean && /^[a-z0-9_]+$/.test(clean)) tags.push(['t', clean]);
  }
  if (input.location?.trim()) tags.push(['location', input.location.trim()]);
  if (input.geohash?.trim()) tags.push(['g', input.geohash.trim().toLowerCase()]);
  if (input.language?.trim()) {
    tags.push(['L', 'ISO-639-1']);
    tags.push(['l', input.language.trim().toLowerCase(), 'ISO-639-1']);
  }
  return {
    kind: PICTURE_KIND,
    content: input.description.trim(),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

function parseImeta(tag: string[]): PictureImage | null {
  let url = '';
  let mime = '';
  let alt: string | undefined;
  let hash: string | undefined;
  let dim: string | undefined;
  let thumbhash: string | undefined;
  let blurhash: string | undefined;
  const fallback: string[] = [];
  const annotateUsers: string[] = [];
  for (const part of tag.slice(1)) {
    const space = part.indexOf(' ');
    if (space < 0) continue;
    const key = part.slice(0, space);
    const value = part.slice(space + 1).trim();
    if (key === 'url') url = value;
    else if (key === 'm') mime = value;
    else if (key === 'alt') alt = value;
    else if (key === 'x') hash = value.toLowerCase();
    else if (key === 'dim') dim = value;
    else if (key === 'thumbhash') thumbhash = value;
    else if (key === 'blurhash') blurhash = value;
    else if (key === 'fallback' && isHttpUrl(value)) fallback.push(value);
    else if (key === 'annotate-user') annotateUsers.push(value);
  }
  if (!url || !isHttpUrl(url) || !isAllowedMime(mime)) return null;
  if (hash && !/^[0-9a-f]{64}$/.test(hash)) hash = undefined;
  return {
    url,
    mime,
    ...(alt ? { alt } : {}),
    ...(hash ? { hash } : {}),
    ...(dim && /^\d+x\d+$/.test(dim) ? { dim } : {}),
    ...(thumbhash ? { thumbhash } : {}),
    ...(blurhash ? { blurhash } : {}),
    ...(fallback.length ? { fallback } : {}),
    ...(annotateUsers.length ? { annotateUsers } : {}),
  };
}

/** Combine the description and NIP-92 image URLs for NoteContent rendering. */
export function pictureGalleryContent(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
}): string | null {
  const parsed = parsePictureEvent(event);
  if (!parsed) return null;
  return [parsed.description, ...parsed.images.map((image) => image.url)]
    .filter((value) => value.trim().length > 0)
    .join('\n\n');
}

export function parsePictureEvent(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
}): ParsedPictureEvent | null {
  if (event.kind !== PICTURE_KIND || typeof event.content !== 'string' || !Array.isArray(event.tags)) return null;
  const images: PictureImage[] = [];
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag[0] !== 'imeta') continue;
    const parsed = parseImeta(tag);
    if (parsed) images.push(parsed);
  }
  if (images.length === 0) return null;
  const title = event.tags.find((t) => t[0] === 'title')?.[1];
  const warningTag = event.tags.find((t) => t[0] === 'content-warning');
  const hashtags = event.tags
    .filter((t) => t[0] === 't' && typeof t[1] === 'string')
    .map((t) => t[1]);
  const pubkeys = event.tags
    .filter((t) => t[0] === 'p' && typeof t[1] === 'string' && /^[0-9a-f]{64}$/i.test(t[1]))
    .map((t) => t[1].toLowerCase());
  return {
    ...(title ? { title } : {}),
    description: event.content,
    images,
    ...(warningTag ? { contentWarning: warningTag[1] || 'Sensitive content' } : {}),
    hashtags,
    pubkeys,
  };
}

export function validatePictureEvent(event: { kind?: number; content?: string; tags?: string[][] }): boolean {
  return parsePictureEvent(event) !== null;
}
