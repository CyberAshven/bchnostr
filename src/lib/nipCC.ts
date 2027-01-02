// NIP-CC: Geocaching Events (draft).
// Kinds 37516 listing, 7516 found log, 7517 verification, 1111 comment log,
// 37517 curation list.

import { finalizeEvent, nip19, verifyEvent, type Event } from 'nostr-tools';

export const GEO_CACHE_KIND = 37516;
export const GEO_FOUND_KIND = 7516;
export const GEO_VERIFICATION_KIND = 7517;
export const GEO_CURATION_KIND = 37517;

export const GEO_CACHE_TYPES = ['traditional', 'multi', 'mystery'] as const;
export const GEO_SIZES = ['micro', 'small', 'regular', 'large', 'other'] as const;
export const GEO_MODIFIERS = ['first-to-find', 'art'] as const;
export const GEO_LOG_TYPES = ['dnf', 'note', 'maintenance', 'archived'] as const;
export const GEOHASH_ALPHABET = '0123456789bcdefghjkmnpqrstuvwxyz';

export type GeocacheSize = typeof GEO_SIZES[number];
export type GeocacheType = typeof GEO_CACHE_TYPES[number];
export type GeocacheModifier = typeof GEO_MODIFIERS[number];
export type GeocacheLogType = typeof GEO_LOG_TYPES[number];

export interface GeocacheListing {
  kind: typeof GEO_CACHE_KIND;
  pubkey: string;
  dTag: string;
  name: string;
  geohashes: string[];
  bestGeohash: string;
  difficulty: number;
  terrain: number;
  size: GeocacheSize;
  cacheType: string;
  modifiers: string[];
  hint?: string;
  mission?: string;
  images: string[];
  relays: string[];
  verification?: string;
  firstToFind?: string;
  description: string;
  coordinate: string;
  createdAt: number;
}

export interface GeocacheListingInput {
  dTag: string;
  name: string;
  geohash: string;
  difficulty: number;
  terrain: number;
  size: GeocacheSize;
  cacheType?: GeocacheType | string;
  modifiers?: string[];
  hint?: string;
  mission?: string;
  images?: string[];
  relays?: string[];
  verification?: string;
  firstToFind?: string;
  description?: string;
  createdAt?: number;
}

export interface GeocacheFoundLog {
  id: string;
  author: string;
  content: string;
  createdAt: number;
  cacheCoordinate: string;
  images: string[];
  verificationEvent?: Event;
  verified: boolean;
}

export interface GeocacheCommentLog {
  id: string;
  author: string;
  content: string;
  createdAt: number;
  cacheCoordinate: string;
  logType: GeocacheLogType;
  images: string[];
}

export interface GeocacheCuration {
  dTag: string;
  title: string;
  description: string;
  image?: string;
  geohashes: string[];
  theme?: string;
  mapStyle?: string;
  cacheCoordinates: string[];
  content: string;
  createdAt: number;
  pubkey: string;
}

const HEX64_RE = /^[0-9a-f]{64}$/i;

function tagList(tags: unknown): string[][] {
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag): tag is string[] =>
    Array.isArray(tag) && tag.every((cell) => typeof cell === 'string'));
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  let clean = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    clean += code < 0x20 || code === 0x7f ? ' ' : ch;
  }
  return clean.trim().slice(0, max);
}

function httpUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function relayUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'wss:' || url.protocol === 'ws:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function isGeohash(value: string): boolean {
  if (typeof value !== 'string' || value.length < 3 || value.length > 12) return false;
  for (const ch of value) {
    if (!GEOHASH_ALPHABET.includes(ch)) return false;
  }
  return true;
}

/** Encode latitude/longitude to a geohash of the requested length. */
export function encodeGeohash(latitude: number, longitude: number, precision = 9): string {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) throw new Error('Latitude must be between -90 and 90');
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new Error('Longitude must be between -180 and 180');
  const chars = Math.max(3, Math.min(12, Math.floor(precision)));
  let latMin = -90;
  let latMax = 90;
  let lonMin = -180;
  let lonMax = 180;
  let hash = '';
  let bit = 0;
  let ch = 0;
  let even = true;
  while (hash.length < chars) {
    if (even) {
      const mid = (lonMin + lonMax) / 2;
      if (longitude >= mid) {
        ch = ch * 2 + 1;
        lonMin = mid;
      } else {
        ch *= 2;
        lonMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (latitude >= mid) {
        ch = ch * 2 + 1;
        latMin = mid;
      } else {
        ch *= 2;
        latMax = mid;
      }
    }
    even = !even;
    bit += 1;
    if (bit === 5) {
      hash += GEOHASH_ALPHABET[ch];
      bit = 0;
      ch = 0;
    }
  }
  return hash;
}

/** Return the approximate center latitude/longitude of a geohash. */
export function decodeGeohashCenter(hash: string): { latitude: number; longitude: number } | null {
  if (!isGeohash(hash)) return null;
  let latMin = -90;
  let latMax = 90;
  let lonMin = -180;
  let lonMax = 180;
  let even = true;
  for (const ch of hash) {
    const value = GEOHASH_ALPHABET.indexOf(ch);
    for (let mask = 16; mask > 0; mask >>= 1) {
      const bit = (value & mask) !== 0;
      if (even) {
        const mid = (lonMin + lonMax) / 2;
        if (bit) lonMin = mid;
        else lonMax = mid;
      } else {
        const mid = (latMin + latMax) / 2;
        if (bit) latMin = mid;
        else latMax = mid;
      }
      even = !even;
    }
  }
  return { latitude: (latMin + latMax) / 2, longitude: (lonMin + lonMax) / 2 };
}

export function geohashPrefixes(hash: string): string[] {
  if (!isGeohash(hash)) throw new Error('Invalid geohash');
  const out: string[] = [];
  for (let len = 3; len <= hash.length; len += 1) out.push(hash.slice(0, len));
  return out;
}

export function validateGeocacheListingInput(input: GeocacheListingInput): string[] {
  const errors: string[] = [];
  if (!cleanText(input.dTag, 128)) errors.push('Cache identifier is required');
  if (!cleanText(input.name, 200)) errors.push('Cache name is required');
  if (!isGeohash(input.geohash)) errors.push('Geohash is invalid');
  else {
    const minLength = input.size === 'micro' ? 9 : 8;
    if (input.geohash.length < minLength) {
      errors.push(`Geohash must be at least ${minLength} characters for ${input.size} caches`);
    }
  }
  if (!Number.isInteger(input.difficulty) || input.difficulty < 1 || input.difficulty > 5) {
    errors.push('Difficulty must be an integer from 1 to 5');
  }
  if (!Number.isInteger(input.terrain) || input.terrain < 1 || input.terrain > 5) {
    errors.push('Terrain must be an integer from 1 to 5');
  }
  if (!(GEO_SIZES as readonly string[]).includes(input.size)) errors.push('Invalid cache size');
  if (input.verification && !HEX64_RE.test(input.verification)) errors.push('Verification pubkey must be 64 hex characters');
  if (input.firstToFind && !HEX64_RE.test(input.firstToFind)) errors.push('First-to-find pubkey must be 64 hex characters');
  const modifiers = input.modifiers || [];
  if (modifiers.includes('first-to-find')) {
    if (!input.verification) errors.push('first-to-find requires a verification pubkey');
    if (!input.firstToFind) errors.push('first-to-find archive needs the winning F pubkey');
  }
  return errors;
}

export function buildGeocacheListingTemplate(input: GeocacheListingInput): {
  kind: typeof GEO_CACHE_KIND;
  content: string;
  tags: string[][];
  created_at: number;
} {
  const errors = validateGeocacheListingInput(input);
  if (errors.length > 0) throw new Error(errors[0]);
  const geohash = input.geohash.toLowerCase();
  const prefixes = geohashPrefixes(geohash);
  const modifiers = [...new Set((input.modifiers || []).map((m) => cleanText(m, 64)).filter(Boolean))];
  const tags: string[][] = [
    ['d', cleanText(input.dTag, 128)],
    ['name', cleanText(input.name, 200)],
    ...prefixes.map((g): string[] => ['g', g]),
    ['D', String(input.difficulty)],
    ['T', String(input.terrain)],
    ['S', input.size],
    ['t', cleanText(input.cacheType || 'traditional', 64) || 'traditional'],
    ...modifiers.map((n): string[] => ['n', n]),
  ];
  const hint = cleanText(input.hint, 500);
  if (hint) tags.push(['hint', hint]);
  const mission = cleanText(input.mission, 500);
  if (mission) tags.push(['mission', mission]);
  for (const image of input.images || []) {
    const url = httpUrl(image);
    if (url) tags.push(['image', url]);
  }
  for (const relay of input.relays || []) {
    const url = relayUrl(relay);
    if (url) tags.push(['r', url]);
  }
  if (input.verification) tags.push(['verification', input.verification.toLowerCase()]);
  if (input.firstToFind) tags.push(['F', input.firstToFind.toLowerCase()]);
  tags.push(['alt', `Geocache: ${cleanText(input.name, 200)} (D${input.difficulty}/T${input.terrain}, ${input.size})`]);
  return {
    kind: GEO_CACHE_KIND,
    content: cleanText(input.description, 20_000),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGeocacheListing(event: {
  kind?: number;
  pubkey?: string;
  created_at?: number;
  content?: string;
  tags?: unknown;
}): GeocacheListing | null {
  if (event.kind !== GEO_CACHE_KIND || typeof event.pubkey !== 'string' || typeof event.created_at !== 'number') return null;
  if (event.pubkey.length !== 64 || !/^[0-9a-f]+$/i.test(event.pubkey)) return null;
  const tags = tagList(event.tags);
  const first = (name: string) => tags.find((t) => t[0] === name)?.[1];
  const all = (name: string) => tags.filter((t) => t[0] === name && t[1]).map((t) => t[1]);
  const dTag = cleanText(first('d'), 128);
  const name = cleanText(first('name'), 200);
  const geohashes = [...new Set(all('g').map((g) => g.toLowerCase()).filter(isGeohash))];
  if (!dTag || !name || geohashes.length === 0) return null;
  const bestGeohash = [...geohashes].sort((a, b) => b.length - a.length)[0];
  const difficulty = Number(first('D'));
  const terrain = Number(first('T'));
  const sizeRaw = first('S');
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) return null;
  if (!Number.isInteger(terrain) || terrain < 1 || terrain > 5) return null;
  if (!sizeRaw || !(GEO_SIZES as readonly string[]).includes(sizeRaw)) return null;
  const modifiers = [...new Set(all('n').map((n) => cleanText(n, 64)).filter(Boolean))];
  const verification = first('verification');
  const firstToFind = first('F');
  return {
    kind: GEO_CACHE_KIND,
    pubkey: event.pubkey.toLowerCase(),
    dTag,
    name,
    geohashes,
    bestGeohash,
    difficulty,
    terrain,
    size: sizeRaw as GeocacheSize,
    cacheType: cleanText(first('t'), 64) || 'traditional',
    modifiers,
    hint: cleanText(first('hint'), 500) || undefined,
    mission: cleanText(first('mission'), 500) || undefined,
    images: all('image').map(httpUrl).filter((x): x is string => Boolean(x)),
    relays: all('r').map(relayUrl).filter((x): x is string => Boolean(x)),
    verification: verification && HEX64_RE.test(verification) ? verification.toLowerCase() : undefined,
    firstToFind: firstToFind && HEX64_RE.test(firstToFind) ? firstToFind.toLowerCase() : undefined,
    description: typeof event.content === 'string' ? event.content : '',
    coordinate: `${GEO_CACHE_KIND}:${event.pubkey.toLowerCase()}:${dTag}`,
    createdAt: event.created_at,
  };
}

export function geocacheNaddr(cache: Pick<GeocacheListing, 'pubkey' | 'dTag' | 'relays'>, relays?: string[]): string {
  return nip19.naddrEncode({
    kind: GEO_CACHE_KIND,
    pubkey: cache.pubkey,
    identifier: cache.dTag,
    relays: relays ?? cache.relays ?? [],
  });
}

export function buildGeocacheVerificationTemplate(input: {
  finderPubkey: string;
  cache: Pick<GeocacheListing, 'pubkey' | 'dTag' | 'relays'>;
  createdAt?: number;
}): { kind: typeof GEO_VERIFICATION_KIND; content: string; tags: string[][]; created_at: number } {
  const finder = input.finderPubkey.trim().toLowerCase();
  if (!HEX64_RE.test(finder)) throw new Error('Finder pubkey must be 64 hex characters');
  const naddr = geocacheNaddr(input.cache);
  return {
    kind: GEO_VERIFICATION_KIND,
    content: `Geocache verification for ${nip19.npubEncode(finder)}`,
    tags: [['a', `${finder}:${naddr}`]],
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

/** Sign a kind 7517 verification event with the cache's verification private key. */
export function signGeocacheVerification(
  secretKey: Uint8Array,
  input: { finderPubkey: string; cache: Pick<GeocacheListing, 'pubkey' | 'dTag' | 'relays'>; createdAt?: number },
): Event {
  return finalizeEvent(buildGeocacheVerificationTemplate(input), secretKey);
}

export function validateEmbeddedVerification(
  verification: Event | null | undefined,
  cache: Pick<GeocacheListing, 'pubkey' | 'dTag' | 'relays' | 'verification'>,
  finderPubkey: string,
): boolean {
  if (!verification || !cache.verification) return false;
  if (verification.kind !== GEO_VERIFICATION_KIND) return false;
  try {
    if (!verifyEvent(verification)) return false;
  } catch {
    return false;
  }
  if (verification.pubkey.toLowerCase() !== cache.verification.toLowerCase()) return false;
  const finder = finderPubkey.toLowerCase();
  if (!HEX64_RE.test(finder)) return false;
  const expectedContent = `Geocache verification for ${nip19.npubEncode(finder)}`;
  if (verification.content !== expectedContent) return false;
  const aTag = tagList(verification.tags).find((tag) => tag[0] === 'a')?.[1];
  if (!aTag) return false;
  const split = aTag.indexOf(':');
  if (split <= 0) return false;
  if (aTag.slice(0, split).toLowerCase() !== finder) return false;
  try {
    const decoded = nip19.decode(aTag.slice(split + 1));
    if (decoded.type !== 'naddr') return false;
    const data = decoded.data;
    return data.kind === GEO_CACHE_KIND
      && data.pubkey.toLowerCase() === cache.pubkey.toLowerCase()
      && data.identifier === cache.dTag;
  } catch {
    return false;
  }
}

export function buildFoundLogTemplate(input: {
  cache: GeocacheListing;
  finderPubkey: string;
  content?: string;
  images?: string[];
  verificationEvent?: Event | null;
  createdAt?: number;
}): { kind: typeof GEO_FOUND_KIND; content: string; tags: string[][]; created_at: number } {
  const tags: string[][] = [['a', input.cache.coordinate]];
  for (const image of input.images || []) {
    const url = httpUrl(image);
    if (url) tags.push(['image', url]);
  }
  if (input.verificationEvent) {
    if (!validateEmbeddedVerification(input.verificationEvent, input.cache, input.finderPubkey)) {
      throw new Error('Verification event does not match this cache or finder');
    }
    tags.push(['verification', JSON.stringify(input.verificationEvent)]);
  }
  tags.push(['alt', `Geocache found: ${input.cache.name}`]);
  return {
    kind: GEO_FOUND_KIND,
    content: cleanText(input.content, 5000),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function buildGeocacheCommentLogTemplate(input: {
  cache: GeocacheListing;
  content: string;
  logType?: GeocacheLogType;
  images?: string[];
  createdAt?: number;
}): { kind: 1111; content: string; tags: string[][]; created_at: number } {
  const content = cleanText(input.content, 5000);
  if (!content) throw new Error('Log message is required');
  const logType = input.logType || 'note';
  if (!(GEO_LOG_TYPES as readonly string[]).includes(logType)) throw new Error('Invalid log type');
  const tags: string[][] = [
    ['A', input.cache.coordinate],
    ['K', String(GEO_CACHE_KIND)],
    ['P', input.cache.pubkey],
    ['a', input.cache.coordinate],
    ['k', String(GEO_CACHE_KIND)],
    ['p', input.cache.pubkey],
    ['t', logType],
  ];
  for (const image of input.images || []) {
    const url = httpUrl(image);
    if (url) tags.push(['image', url]);
  }
  tags.push(['alt', `Geocache ${logType} log: ${input.cache.name}`]);
  return {
    kind: 1111,
    content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseFoundLog(event: {
  id?: string;
  kind?: number;
  pubkey?: string;
  created_at?: number;
  content?: string;
  tags?: unknown;
}): GeocacheFoundLog | null {
  if (event.kind !== GEO_FOUND_KIND || typeof event.pubkey !== 'string' || typeof event.created_at !== 'number' || typeof event.id !== 'string') return null;
  const tags = tagList(event.tags);
  const coord = tags.find((t) => t[0] === 'a')?.[1];
  if (!coord || !coord.startsWith(`${GEO_CACHE_KIND}:`)) return null;
  const verificationRaw = tags.find((t) => t[0] === 'verification')?.[1];
  let verificationEvent: Event | undefined;
  if (verificationRaw) {
    try {
      const parsed: unknown = JSON.parse(verificationRaw);
      if (parsed && typeof parsed === 'object') verificationEvent = parsed as Event;
    } catch {
      verificationEvent = undefined;
    }
  }
  return {
    id: event.id,
    author: event.pubkey.toLowerCase(),
    content: typeof event.content === 'string' ? event.content : '',
    createdAt: event.created_at,
    cacheCoordinate: coord,
    images: tags.filter((t) => t[0] === 'image' && t[1]).map((t) => httpUrl(t[1])).filter((x): x is string => Boolean(x)),
    verificationEvent,
    verified: Boolean(verificationEvent && verifyEvent(verificationEvent)),
  };
}

export function parseCommentLog(event: {
  id?: string;
  kind?: number;
  pubkey?: string;
  created_at?: number;
  content?: string;
  tags?: unknown;
}): GeocacheCommentLog | null {
  if (event.kind !== 1111 || typeof event.pubkey !== 'string' || typeof event.created_at !== 'number' || typeof event.id !== 'string') return null;
  const tags = tagList(event.tags);
  const root = tags.find((t) => t[0] === 'A')?.[1];
  if (!root || !root.startsWith(`${GEO_CACHE_KIND}:`)) return null;
  const typeRaw = tags.find((t) => t[0] === 't')?.[1] || 'note';
  const logType = (GEO_LOG_TYPES as readonly string[]).includes(typeRaw) ? typeRaw as GeocacheLogType : 'note';
  return {
    id: event.id,
    author: event.pubkey.toLowerCase(),
    content: typeof event.content === 'string' ? event.content : '',
    createdAt: event.created_at,
    cacheCoordinate: root,
    logType,
    images: tags.filter((t) => t[0] === 'image' && t[1]).map((t) => httpUrl(t[1])).filter((x): x is string => Boolean(x)),
  };
}

export function parseGeocacheCuration(event: {
  kind?: number;
  pubkey?: string;
  created_at?: number;
  content?: string;
  tags?: unknown;
}): GeocacheCuration | null {
  if (event.kind !== GEO_CURATION_KIND || typeof event.pubkey !== 'string' || typeof event.created_at !== 'number') return null;
  const tags = tagList(event.tags);
  const first = (name: string) => tags.find((t) => t[0] === name)?.[1];
  const dTag = cleanText(first('d'), 128);
  const title = cleanText(first('title'), 200);
  if (!dTag || !title) return null;
  const cacheCoordinates = tags
    .filter((t) => t[0] === 'a' && typeof t[1] === 'string' && t[1].startsWith(`${GEO_CACHE_KIND}:`))
    .map((t) => t[1]);
  return {
    dTag,
    title,
    description: cleanText(first('description'), 500),
    image: first('image') ? httpUrl(first('image')!) || undefined : undefined,
    geohashes: tags.filter((t) => t[0] === 'g' && t[1]).map((t) => t[1].toLowerCase()).filter(isGeohash),
    theme: cleanText(first('theme'), 100) || undefined,
    mapStyle: cleanText(first('map'), 100) || undefined,
    cacheCoordinates,
    content: typeof event.content === 'string' ? event.content : '',
    createdAt: event.created_at,
    pubkey: event.pubkey.toLowerCase(),
  };
}

export function buildGeocacheCurationTemplate(input: {
  dTag: string;
  title: string;
  description?: string;
  content?: string;
  image?: string;
  geohash?: string;
  theme?: string;
  mapStyle?: string;
  cacheCoordinates: string[];
  createdAt?: number;
}): { kind: typeof GEO_CURATION_KIND; content: string; tags: string[][]; created_at: number } {
  const dTag = cleanText(input.dTag, 128);
  const title = cleanText(input.title, 200);
  if (!dTag || !title) throw new Error('Curation list identifier and title are required');
  const tags: string[][] = [['d', dTag], ['title', title]];
  const description = cleanText(input.description, 500);
  if (description) tags.push(['description', description]);
  if (input.image) {
    const image = httpUrl(input.image);
    if (image) tags.push(['image', image]);
  }
  if (input.geohash) {
    for (const prefix of geohashPrefixes(input.geohash.toLowerCase())) tags.push(['g', prefix]);
  }
  const theme = cleanText(input.theme, 100);
  if (theme) tags.push(['theme', theme]);
  const mapStyle = cleanText(input.mapStyle, 100);
  if (mapStyle) tags.push(['map', mapStyle]);
  const seen = new Set<string>();
  for (const coord of input.cacheCoordinates) {
    if (!coord.startsWith(`${GEO_CACHE_KIND}:`)) continue;
    if (seen.has(coord)) continue;
    seen.add(coord);
    tags.push(['a', coord]);
  }
  tags.push(['alt', `Geocache trail: ${title}`]);
  return {
    kind: GEO_CURATION_KIND,
    content: cleanText(input.content, 20_000),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}
