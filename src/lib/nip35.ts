// NIP-35: Torrents (kind 2003) and torrent comments (kind 2004, NIP-10).

export const TORRENT_KIND = 2003;
export const TORRENT_COMMENT_KIND = 2004;

const HEX40_RE = /^[0-9a-f]{40}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/i;

export interface TorrentFileEntry {
  name: string;
  size?: number;
}

export interface TorrentExternalId {
  prefix: string;
  value: string;
  raw: string;
}

export interface ParsedTorrent {
  title: string;
  infoHash: string;
  infoHashVersion: 1 | 2;
  magnet: string;
  description: string;
  files: TorrentFileEntry[];
  trackers: string[];
  tags: string[];
  externalIds: TorrentExternalId[];
  alt: string | null;
}

export interface TorrentInput {
  title: string;
  infoHash: string;
  description?: string;
  files?: TorrentFileEntry[];
  trackers?: string[];
  tags?: string[];
  externalIds?: string[];
  createdAt?: number;
}

export interface TorrentTemplate {
  kind: typeof TORRENT_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface TorrentCommentInput {
  content: string;
  torrentId: string;
  torrentAuthor: string;
  parentId?: string;
  parentAuthor?: string;
  createdAt?: number;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 0x20 || code === 0x7f ? (ch === '\n' || ch === '\t' ? ch : ' ') : ch;
  }
  return out.trim().slice(0, max);
}

function validateTrackerUrl(value: string): string {
  const raw = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Tracker must be a valid udp://, http:// or https:// URL');
  }
  if (!['udp:', 'http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Tracker must use udp, http or https');
  }
  if (!parsed.hostname || raw.length > 500) throw new Error('Invalid tracker URL');
  return parsed.toString();
}

export function torrentInfoHashVersion(hash: string): 1 | 2 | null {
  if (HEX40_RE.test(hash)) return 1;
  if (HEX64_RE.test(hash)) return 2;
  return null;
}

export function buildMagnetUri(input: {
  title: string;
  infoHash: string;
  trackers?: string[];
}): string {
  const version = torrentInfoHashVersion(input.infoHash);
  if (!version) throw new Error('Torrent info hash must be 40 or 64 hex characters');
  const params = new URLSearchParams();
  params.set(
    'xt',
    version === 1 ? `urn:btih:${input.infoHash.toLowerCase()}` : `urn:btmh:1220${input.infoHash.toLowerCase()}`,
  );
  const name = cleanText(input.title, 200);
  if (name) params.set('dn', name);
  for (const tracker of input.trackers || []) params.append('tr', tracker);
  return `magnet:?${params.toString()}`;
}

export function externalIdUrl(external: TorrentExternalId): string | null {
  const value = encodeURIComponent(external.value);
  switch (external.prefix) {
    case 'imdb':
      return `https://www.imdb.com/title/${value}/`;
    case 'tmdb': {
      const [mediaType = 'movie', id] = external.value.split(':');
      if (!id || !/^(movie|tv)$/.test(mediaType)) return null;
      return `https://www.themoviedb.org/${mediaType}/${encodeURIComponent(id)}`;
    }
    case 'ttvdb': {
      const [mediaType = 'series', id] = external.value.split(':');
      if (!id || !/^(series|movie)$/.test(mediaType)) return null;
      return `https://www.thetvdb.com/${mediaType === 'series' ? 'series' : 'movies'}/${encodeURIComponent(id)}`;
    }
    case 'mal': {
      const [mediaType = 'anime', id] = external.value.split(':');
      if (!id || !/^(anime|manga)$/.test(mediaType)) return null;
      return `https://myanimelist.net/${mediaType}/${encodeURIComponent(id)}`;
    }
    case 'anilist':
      return `https://anilist.co/anime/${value}`;
    default:
      return null;
  }
}

function parseExternalId(raw: string): TorrentExternalId | null {
  const clean = cleanText(raw, 300);
  const index = clean.indexOf(':');
  if (index <= 0 || index >= clean.length - 1) return null;
  const prefix = clean.slice(0, index).toLowerCase();
  const value = clean.slice(index + 1);
  if (!/^[a-z0-9_]+$/.test(prefix) || !value.trim()) return null;
  return { prefix, value, raw: clean };
}

export function buildTorrentTemplate(input: TorrentInput): TorrentTemplate {
  const title = cleanText(input.title, 200);
  if (!title) throw new Error('Torrent title is required');
  const infoHash = input.infoHash.trim().toLowerCase();
  if (!HEX40_RE.test(infoHash) && !HEX64_RE.test(infoHash)) {
    throw new Error('Torrent info hash must be 40 or 64 hex characters');
  }
  const tags: string[][] = [
    ['title', title],
    ['x', infoHash],
  ];
  const files: TorrentFileEntry[] = [];
  for (const file of input.files || []) {
    const name = cleanText(file.name, 1000);
    if (!name) throw new Error('Torrent file name is required');
    const size = typeof file.size === 'number' && Number.isFinite(file.size) && file.size >= 0
      ? Math.floor(file.size)
      : undefined;
    if (file.size !== undefined && size === undefined) throw new Error('Torrent file size must be a non-negative number');
    files.push({ name, ...(size !== undefined ? { size } : {}) });
    tags.push(size !== undefined ? ['file', name, String(size)] : ['file', name]);
  }
  const trackers: string[] = [];
  for (const tracker of input.trackers || []) {
    if (!tracker.trim()) continue;
    const clean = validateTrackerUrl(tracker);
    if (!trackers.includes(clean)) {
      trackers.push(clean);
      tags.push(['tracker', clean]);
    }
  }
  const externalIds: string[] = [];
  for (const raw of input.externalIds || []) {
    const parsed = parseExternalId(raw);
    if (parsed) {
      externalIds.push(parsed.raw);
      tags.push(['i', parsed.raw]);
    }
  }
  const seenTags = new Set<string>();
  for (const rawTag of input.tags || []) {
    const tag = cleanText(rawTag, 64).toLowerCase().replace(/\s+/g, '-');
    if (!tag || seenTags.has(tag)) continue;
    seenTags.add(tag);
    tags.push(['t', tag]);
  }
  tags.push(['alt', `Torrent: ${title}`]);
  return {
    kind: TORRENT_KIND,
    content: cleanText(input.description, 100_000),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseTorrentEvent(event: {
  kind?: number;
  content?: string;
  tags?: unknown;
}): ParsedTorrent | null {
  if (event.kind !== TORRENT_KIND || typeof event.content !== 'string' || !Array.isArray(event.tags)) return null;
  const tags = event.tags.filter((t): t is string[] =>
    Array.isArray(t) && t.every((cell) => typeof cell === 'string'));
  const value = (name: string) => tags.find((t) => t[0] === name)?.[1];
  const all = (name: string) => tags.filter((t) => t[0] === name && t[1]).map((t) => t);
  const infoHash = (value('x') || '').trim().toLowerCase();
  const version = torrentInfoHashVersion(infoHash);
  if (!version) return null;
  const title = cleanText(value('title'), 200) || cleanText(event.content.split('\n')[0], 200) || 'Untitled torrent';
  const files: TorrentFileEntry[] = [];
  for (const tag of all('file')) {
    const name = cleanText(tag[1], 1000);
    if (!name) continue;
    const parsedSize = tag[2] === undefined ? undefined : Number(tag[2]);
    files.push({
      name,
      ...(parsedSize !== undefined && Number.isFinite(parsedSize) && parsedSize >= 0 ? { size: parsedSize } : {}),
    });
  }
  const trackers: string[] = [];
  for (const tag of all('tracker')) {
    const tracker = cleanText(tag[1], 500);
    if (!tracker) continue;
    try {
      const clean = validateTrackerUrl(tracker);
      if (!trackers.includes(clean)) trackers.push(clean);
    } catch {
      /* ignore malformed tracker in untrusted events */
    }
  }
  const externalIds: TorrentExternalId[] = [];
  for (const tag of all('i')) {
    const parsed = parseExternalId(tag[1]);
    if (parsed) externalIds.push(parsed);
  }
  const topicTags = all('t').map((t) => cleanText(t[1], 64)).filter(Boolean);
  const alt = getAlt(tags);
  return {
    title,
    infoHash,
    infoHashVersion: version,
    magnet: buildMagnetUri({ title, infoHash, trackers }),
    description: event.content,
    files,
    trackers,
    tags: [...new Set(topicTags)],
    externalIds,
    alt,
  };
}

function getAlt(tags: string[][]): string | null {
  const alt = tags.find((t) => t[0] === 'alt')?.[1];
  return alt ? cleanText(alt, 500) : null;
}

export function buildTorrentCommentTemplate(input: TorrentCommentInput): {
  kind: typeof TORRENT_COMMENT_KIND;
  content: string;
  tags: string[][];
  created_at: number;
} {
  const content = input.content.trim();
  if (!content) throw new Error('Comment is empty');
  if (!HEX64_RE.test(input.torrentId) || !HEX64_RE.test(input.torrentAuthor)) {
    throw new Error('Torrent id and author must be 64 hex characters');
  }
  const parentId = input.parentId?.trim() || input.torrentId;
  const parentAuthor = input.parentAuthor?.trim() || input.torrentAuthor;
  if (!HEX64_RE.test(parentId) || !HEX64_RE.test(parentAuthor)) {
    throw new Error('Parent id and author must be 64 hex characters');
  }
  const tags: string[][] = [['e', input.torrentId, '', 'root']];
  if (parentId !== input.torrentId) {
    tags.push(['e', parentId, '', 'reply']);
  } else {
    tags.push(['e', input.torrentId, '', 'reply']);
  }
  tags.push(['p', input.torrentAuthor]);
  if (parentAuthor !== input.torrentAuthor) tags.push(['p', parentAuthor]);
  return {
    kind: TORRENT_COMMENT_KIND,
    content: content.slice(0, 50_000),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}
