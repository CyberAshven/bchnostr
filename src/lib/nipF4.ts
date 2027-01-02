// NIP-F4 Podcasts: kind 10154 show, 10064 authored podcasts, 54 episodes,
// 10054 favorite podcasts.

export const PODCAST_SHOW_KIND = 10154;
export const PODCAST_AUTHORED_KIND = 10064;
export const PODCAST_EPISODE_KIND = 54;
export const PODCAST_FAVORITES_KIND = 10054;

export interface PodcastEpisodeAudio {
  url: string;
  mimeType?: string;
}

export interface PodcastShowInput {
  title: string;
  description?: string;
  image?: string;
  websites?: string[];
  authors?: Array<{ pubkey: string; role?: 'host' | 'cohost' | 'editor' }>;
}

export interface PodcastEpisodeInput {
  title: string;
  audio: PodcastEpisodeAudio[];
  description?: string;
  image?: string;
  content?: string;
  createdAt?: number;
}

export interface ParsedPodcastShow {
  title: string;
  description?: string;
  image?: string;
  websites: string[];
  authors: Array<{ pubkey: string; role?: string }>;
}

export interface ParsedPodcastEpisode {
  title: string;
  audio: PodcastEpisodeAudio[];
  description?: string;
  image?: string;
  content: string;
}

export interface NipF4Template {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function buildPodcastShowTemplate(input: PodcastShowInput): NipF4Template {
  if (!input.title.trim()) throw new Error('Podcast title is required');
  const tags: string[][] = [['title', input.title.trim().slice(0, 300)]];
  if (input.image && isHttpUrl(input.image)) tags.push(['image', input.image]);
  if (input.description?.trim()) tags.push(['description', input.description.trim()]);
  for (const website of input.websites || []) if (isHttpUrl(website)) tags.push(['website', website]);
  for (const author of input.authors || []) {
    if (!/^[0-9a-f]{64}$/i.test(author.pubkey)) continue;
    if (author.role) tags.push(['p', author.pubkey.toLowerCase(), author.role]);
    else tags.push(['p', author.pubkey.toLowerCase()]);
  }
  return { kind: PODCAST_SHOW_KIND, content: '', tags, created_at: Math.floor(Date.now() / 1000) };
}

export function parsePodcastShow(event: { kind?: number; tags?: string[][]; content?: string }): ParsedPodcastShow | null {
  if (event.kind !== PODCAST_SHOW_KIND || !Array.isArray(event.tags)) return null;
  const title = event.tags.find((t) => t[0] === 'title')?.[1];
  if (!title) return null;
  const value = (name: string) => event.tags!.find((t) => t[0] === name)?.[1];
  const websites = event.tags.filter((t) => t[0] === 'website' && t[1] && isHttpUrl(t[1])).map((t) => t[1]);
  const authors = event.tags
    .filter((t) => t[0] === 'p' && t[1] && /^[0-9a-f]{64}$/i.test(t[1]))
    .map((t) => ({ pubkey: t[1].toLowerCase(), ...(t[2] ? { role: t[2] } : {}) }));
  return {
    title,
    ...(value('description') ? { description: value('description') } : {}),
    ...(value('image') && isHttpUrl(value('image')!) ? { image: value('image') } : {}),
    websites,
    authors,
  };
}

export function buildAuthoredPodcastsTemplate(podcastPubkeys: string[]): NipF4Template {
  const tags: string[][] = [];
  const seen = new Set<string>();
  for (const pubkey of podcastPubkeys) {
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error('Podcast pubkey must be 64 hex characters');
    const key = pubkey.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(['p', key]);
  }
  return { kind: PODCAST_AUTHORED_KIND, content: '', tags, created_at: Math.floor(Date.now() / 1000) };
}

export function parseAuthoredPodcasts(tags: readonly string[][] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  return tags
    .filter((t) => Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string' && /^[0-9a-f]{64}$/i.test(t[1]))
    .map((t) => t[1].toLowerCase());
}

export function buildPodcastEpisodeTemplate(input: PodcastEpisodeInput): NipF4Template {
  if (!input.title.trim()) throw new Error('Episode title is required');
  const audio = input.audio.filter((a) => isHttpUrl(a.url));
  if (audio.length === 0) throw new Error('At least one audio URL is required');
  const tags: string[][] = [['title', input.title.trim().slice(0, 300)]];
  if (input.image && isHttpUrl(input.image)) tags.push(['image', input.image]);
  if (input.description?.trim()) tags.push(['description', input.description.trim()]);
  for (const item of audio) {
    if (item.mimeType) tags.push(['audio', item.url, item.mimeType]);
    else tags.push(['audio', item.url]);
  }
  return {
    kind: PODCAST_EPISODE_KIND,
    content: input.content || '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parsePodcastEpisode(event: { kind?: number; tags?: string[][]; content?: string }): ParsedPodcastEpisode | null {
  if (event.kind !== PODCAST_EPISODE_KIND || !Array.isArray(event.tags)) return null;
  const title = event.tags.find((t) => t[0] === 'title')?.[1];
  if (!title) return null;
  const audio = event.tags
    .filter((t) => t[0] === 'audio' && t[1] && isHttpUrl(t[1]))
    .map((t) => ({ url: t[1], ...(t[2] ? { mimeType: t[2] } : {}) }));
  if (audio.length === 0) return null;
  const value = (name: string) => event.tags!.find((t) => t[0] === name)?.[1];
  return {
    title,
    audio,
    ...(value('description') ? { description: value('description') } : {}),
    ...(value('image') && isHttpUrl(value('image')!) ? { image: value('image') } : {}),
    content: typeof event.content === 'string' ? event.content : '',
  };
}

export function buildFavoritePodcastsTemplate(podcastPubkeys: string[]): NipF4Template {
  return {
    kind: PODCAST_FAVORITES_KIND,
    content: '',
    tags: podcastPubkeys
      .filter((p) => /^[0-9a-f]{64}$/i.test(p))
      .map((p) => ['p', p.toLowerCase()]),
    created_at: Math.floor(Date.now() / 1000),
  };
}

export function parseFavoritePodcasts(tags: readonly string[][] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags
    .filter((t) => Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string' && /^[0-9a-f]{64}$/i.test(t[1]))
    .map((t) => t[1].toLowerCase()))];
}
