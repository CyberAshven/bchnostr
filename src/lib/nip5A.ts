// NIP-5A static websites (nsites): kinds 15128 root, 35128 named, 5128 snapshot.
//
// Pure validation/building helpers plus canonical subdomain and path helpers.
// This module never fetches blobs; callers must verify blob bytes against the
// manifest hash before serving or displaying them.

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { nip19 } from 'nostr-tools';
import { normalizeWssRelayUrl } from './relayPolicy';

export const NSITE_ROOT_KIND = 15128;
export const NSITE_NAMED_KIND = 35128;
export const NSITE_SNAPSHOT_KIND = 5128;

export const NSITE_DEFAULT_HOST = 'nsite-host.com';
export const NSITE_MAX_PATH_TAGS = 5000;
export const NSITE_MAX_TAGS = 10000;
export const NSITE_MAX_TOTAL_TAG_BYTES = 2000000;

export interface NsiteTemplate {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface NsitePathEntry {
  path: string;
  sha256: string;
}

export interface NsiteAppRef {
  address: string;
  kind: number;
  pubkey: string;
  dTag: string;
  relay: string;
}

export interface NsiteManifest {
  kind: typeof NSITE_ROOT_KIND | typeof NSITE_NAMED_KIND | typeof NSITE_SNAPSHOT_KIND;
  identifier?: string;
  paths: NsitePathEntry[];
  aggregateHash: string;
  declaredAggregateHash?: string;
  title?: string;
  description?: string;
  servers: string[];
  apps: NsiteAppRef[];
  source?: string;
  lineage: { parent?: string; origin?: string };
  createdAt: number;
  id?: string;
  pubkey?: string;
}

export interface NsiteManifestInput {
  paths: NsitePathEntry[];
  title?: string;
  description?: string;
  servers?: string[];
  apps?: Array<{ address: string; relay: string }>;
  source?: string;
  lineage?: { parent: string; origin: string };
  createdAt?: number;
}

export interface NsiteNamedInput extends NsiteManifestInput {
  identifier: string;
}

export interface NsiteSnapshotInput extends NsiteManifestInput {
  sourceAddress: string;
  aggregateHash?: string;
  origin?: string;
}

export interface NsiteAddress {
  kind: number;
  pubkey: string;
  dTag: string;
}

export type NsiteLabel =
  | { type: 'root'; pubkey: string; npub: string }
  | { type: 'named'; pubkey: string; dTag: string; pubkeyB36: string }
  | { type: 'snapshot'; eventId: string; snapshotIdB36: string };

export interface NsitePathResolution {
  requestedPath: string;
  resolvedPath: string;
  sha256: string;
  fallback: 'exact' | 'index' | '404';
}

const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz';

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

function cleanProfileText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(value, true)
    .trim()
    .slice(0, maxLength);
}

export function isValidNamedSiteIdentifier(value: unknown): value is string {
  return typeof value === 'string'
    && /^[a-z0-9-]{1,13}$/.test(value)
    && !value.endsWith('-');
}

export function normalizeSha256Hex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!/^[0-9a-f]{64}$/i.test(value)) return null;
  return value.toLowerCase();
}

export function isValidNsitePath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 2 || value.length > 1024) return false;
  if (!value.startsWith('/')) return false;
  if (hasControlChars(value) || /[\s\\?#]/.test(value)) return false;
  const segments = value.slice(1).split('/');
  if (segments.length === 0) return false;
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return false;
  }
  const filename = segments[segments.length - 1];
  return /^[^/]+\.[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(filename);
}

function assertPath(value: unknown): string {
  if (!isValidNsitePath(value)) {
    throw new Error('Nsite path must be an absolute path ending in a filename with an extension');
  }
  return value;
}

function assertHash(value: unknown): string {
  const hash = normalizeSha256Hex(value);
  if (!hash) throw new Error('Nsite hash must be a 64-character SHA-256 hex digest');
  return hash;
}

export function normalizeBlossomServerUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1024 || hasControlChars(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (url.search || url.hash) return null;
    if (!url.hostname) return null;
    url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

function assertServerUrl(value: unknown): string {
  const server = normalizeBlossomServerUrl(value);
  if (!server) throw new Error('Blossom server hint must be an https:// URL without credentials or query');
  return server;
}

export function isValidNsiteSourceUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1024 || /\s/.test(trimmed) || hasControlChars(trimmed)) return false;
  if (/^https:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return url.protocol === 'https:' && !url.username && !url.password && Boolean(url.hostname);
    } catch {
      return false;
    }
  }
  if (/^nostr:\/\//i.test(trimmed)) {
    const rest = trimmed.slice('nostr://'.length);
    if (!rest || rest.length > 900) return false;
    if (/^naddr1[0-9a-z]+$/i.test(rest)) {
      try {
        const decoded = nip19.decode(rest.toLowerCase());
        return decoded.type === 'naddr' && decoded.data.kind === 30617;
      } catch {
        return false;
      }
    }
    const parts = rest.split('/');
    if (parts.length < 2 || parts.length > 3) return false;
    if (parts.some((part) => !part || part.length > 512 || !/^[A-Za-z0-9._~%:@!$&'()*+,;=-]+$/.test(part))) return false;
    return true;
  }
  return false;
}

function assertSourceUrl(value: unknown): string {
  if (!isValidNsiteSourceUrl(value)) throw new Error('Nsite source must be an https:// URL or nostr:// git URL');
  return value.trim();
}

function parseNsiteAddress(value: unknown, kinds: readonly number[]): NsiteAddress | null {
  if (typeof value !== 'string' || value.length > 256) return null;
  const parts = value.split(':');
  if (parts.length !== 3) return null;
  const [kindRaw, pubkeyRaw, dTag] = parts;
  if (!/^\d+$/.test(kindRaw)) return null;
  const kind = Number(kindRaw);
  if (!kinds.includes(kind)) return null;
  if (!isHex64(pubkeyRaw)) return null;
  const pubkey = pubkeyRaw.toLowerCase();
  if (kind === NSITE_ROOT_KIND) {
    if (dTag !== '') return null;
  } else if (kind === NSITE_NAMED_KIND) {
    if (!isValidNamedSiteIdentifier(dTag)) return null;
  }
  return { kind, pubkey, dTag };
}

function parseAddressableNsiteAddress(value: unknown): NsiteAddress | null {
  return parseNsiteAddress(value, [NSITE_ROOT_KIND, NSITE_NAMED_KIND]);
}

export function parseAppAddress(value: unknown): { kind: number; pubkey: string; dTag: string } | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  const first = value.indexOf(':');
  const second = value.indexOf(':', first + 1);
  if (first <= 0 || second <= first + 1) return null;
  const kindRaw = value.slice(0, first);
  const pubkeyRaw = value.slice(first + 1, second);
  const dTag = value.slice(second + 1);
  if (!/^\d+$/.test(kindRaw)) return null;
  const kind = Number(kindRaw);
  if (!Number.isInteger(kind) || kind < 30000 || kind > 39999) return null;
  if (!isHex64(pubkeyRaw)) return null;
  if (!dTag || dTag.length > 256 || /\s/.test(dTag) || hasControlChars(dTag)) return null;
  return { kind, pubkey: pubkeyRaw.toLowerCase(), dTag };
}

function parseAppTag(tag: string[]): NsiteAppRef | null {
  if (tag.length !== 3) return null;
  const parsed = parseAppAddress(tag[1]);
  if (!parsed) return null;
  const relay = normalizeWssRelayUrl(tag[2]);
  if (!relay) return null;
  return {
    address: `${parsed.kind}:${parsed.pubkey}:${parsed.dTag}`,
    kind: parsed.kind,
    pubkey: parsed.pubkey,
    dTag: parsed.dTag,
    relay,
  };
}

function assertAppTag(address: string, relay: string): string[] {
  const parsed = parseAppAddress(address);
  if (!parsed) throw new Error('Nsite app tag must use an addressable kind:pubkey:d address');
  const normalizedRelay = normalizeWssRelayUrl(relay);
  if (!normalizedRelay) throw new Error('Nsite app relay must be an allowed wss:// relay');
  return ['app', `${parsed.kind}:${parsed.pubkey}:${parsed.dTag}`, normalizedRelay];
}

function tagName(tag: string[]): string {
  return tag[0] ?? '';
}

function tagsNamed(tags: readonly string[][], name: string): string[][] {
  return tags.filter((tag) => tagName(tag) === name);
}

function validateTagsBounds(value: unknown): value is string[][] {
  if (!Array.isArray(value) || value.length > NSITE_MAX_TAGS) return false;
  let totalBytes = 0;
  for (const tag of value) {
    if (!Array.isArray(tag) || tag.length === 0 || tag.length > 8) return false;
    for (const item of tag) {
      if (typeof item !== 'string' || item.length > 4096) return false;
      totalBytes += item.length;
      if (totalBytes > NSITE_MAX_TOTAL_TAG_BYTES) return false;
    }
  }
  return true;
}

function parsePathTags(tags: readonly string[][]): NsitePathEntry[] | null {
  const pathTags = tagsNamed(tags, 'path');
  if (pathTags.length === 0 || pathTags.length > NSITE_MAX_PATH_TAGS) return null;
  const paths: NsitePathEntry[] = [];
  const seen = new Set<string>();
  for (const tag of pathTags) {
    if (tag.length !== 3) return null;
    if (!isValidNsitePath(tag[1])) return null;
    const hash = normalizeSha256Hex(tag[2]);
    if (!hash) return null;
    if (seen.has(tag[1])) return null;
    seen.add(tag[1]);
    paths.push({ path: tag[1], sha256: hash });
  }
  return paths;
}

/** Build normalized path entries from raw tags; null when any path tag is invalid. */
export function parseNsitePathTags(tags: unknown): NsitePathEntry[] | null {
  if (!validateTagsBounds(tags)) return null;
  return parsePathTags(tags);
}

/**
 * NIP-5A aggregate hash: sha256 of sorted `<sha256> <absolute-path>\n` lines
 * built from path tags only. Order-independent and ignores other fields.
 */
export function computeAggregateHash(paths: readonly NsitePathEntry[]): string {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > NSITE_MAX_PATH_TAGS) {
    throw new Error('At least one valid path is required for the aggregate hash');
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const entry of paths) {
    const path = assertPath(entry.path);
    const hash = assertHash(entry.sha256);
    if (seen.has(path)) throw new Error(`Duplicate nsite path: ${path}`);
    seen.add(path);
    lines.push(`${hash} ${path}\n`);
  }
  lines.sort();
  return bytesToHex(sha256(new TextEncoder().encode(lines.join(''))));
}

/** Verify raw blob bytes against a manifest path hash before serving them. */
export function verifyNsiteBlobHash(bytes: Uint8Array, expectedHash: string): boolean {
  const hash = normalizeSha256Hex(expectedHash);
  if (!hash) return false;
  return bytesToHex(sha256(bytes)) === hash;
}

/** BUD-01 blob URL for a verified SHA-256 on a Blossom server. */
export function blossomBlobUrl(serverUrl: string, sha256Hex: string): string | null {
  const server = normalizeBlossomServerUrl(serverUrl);
  const hash = normalizeSha256Hex(sha256Hex);
  if (!server || !hash) return null;
  return `${server}/${hash}`;
}

function cleanPaths(paths: readonly NsitePathEntry[]): NsitePathEntry[] {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error('An nsite manifest needs at least one path');
  if (paths.length > NSITE_MAX_PATH_TAGS) throw new Error('Too many path tags');
  const seen = new Set<string>();
  const clean: NsitePathEntry[] = [];
  for (const entry of paths) {
    const path = assertPath(entry.path);
    const hash = assertHash(entry.sha256);
    if (seen.has(path)) throw new Error(`Duplicate nsite path: ${path}`);
    seen.add(path);
    clean.push({ path, sha256: hash });
  }
  return clean.sort((a, b) => a.path.localeCompare(b.path));
}

function buildManifestTail(input: NsiteManifestInput, paths: NsitePathEntry[], aggregateHash: string): string[][] {
  const tags: string[][] = [];
  const title = cleanProfileText(input.title, 200);
  const description = cleanProfileText(input.description, 1000);
  if (input.title !== undefined && input.title.trim().length > 200) throw new Error('Nsite title is too long');
  if (input.description !== undefined && input.description.trim().length > 1000) throw new Error('Nsite description is too long');
  if (title) tags.push(['title', title]);
  if (description) tags.push(['description', description]);
  if (input.source !== undefined) tags.push(['source', assertSourceUrl(input.source)]);
  if (input.lineage) {
    const parent = parseAddressableNsiteAddress(input.lineage.parent);
    const origin = parseAddressableNsiteAddress(input.lineage.origin);
    if (!parent || !origin) throw new Error('Copied nsite lineage needs valid parent a and origin A addresses');
    tags.push(['a', `${parent.kind}:${parent.pubkey}:${parent.dTag}`]);
    tags.push(['A', `${origin.kind}:${origin.pubkey}:${origin.dTag}`]);
  }
  const servers = input.servers ?? [];
  if (servers.length > 20) throw new Error('Too many Blossom server hints');
  const seenServers = new Set<string>();
  for (const server of servers) {
    const normalized = assertServerUrl(server);
    if (seenServers.has(normalized)) continue;
    seenServers.add(normalized);
    tags.push(['server', normalized]);
  }
  const apps = input.apps ?? [];
  if (apps.length > 50) throw new Error('Too many app tags');
  for (const app of apps) tags.push(assertAppTag(app.address, app.relay));
  tags.push(['x', aggregateHash, 'aggregate']);
  return tags;
}

export function buildRootSiteTemplate(input: NsiteManifestInput): NsiteTemplate {
  const paths = cleanPaths(input.paths);
  const aggregateHash = computeAggregateHash(paths);
  const tags: string[][] = [
    ...paths.map((entry) => ['path', entry.path, entry.sha256] as string[]),
    ...buildManifestTail(input, paths, aggregateHash),
  ];
  return {
    kind: NSITE_ROOT_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function buildNamedSiteTemplate(input: NsiteNamedInput): NsiteTemplate {
  if (!isValidNamedSiteIdentifier(input.identifier)) {
    throw new Error('Named nsite identifier must match ^[a-z0-9-]{1,13}$ and must not end with -');
  }
  const paths = cleanPaths(input.paths);
  const aggregateHash = computeAggregateHash(paths);
  const tags: string[][] = [
    ['d', input.identifier],
    ...paths.map((entry) => ['path', entry.path, entry.sha256] as string[]),
    ...buildManifestTail(input, paths, aggregateHash),
  ];
  return {
    kind: NSITE_NAMED_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function buildSnapshotTemplate(input: NsiteSnapshotInput): NsiteTemplate {
  const parent = parseAddressableNsiteAddress(input.sourceAddress);
  if (!parent) throw new Error('Snapshot sourceAddress must reference a kind 15128 or 35128 nsite');
  const paths = cleanPaths(input.paths);
  const aggregateHash = computeAggregateHash(paths);
  if (input.aggregateHash !== undefined) {
    const expected = assertHash(input.aggregateHash);
    if (expected !== aggregateHash) throw new Error('Snapshot aggregate x tag does not match its path tags');
  }
  const tags: string[][] = [
    ['a', `${parent.kind}:${parent.pubkey}:${parent.dTag}`],
  ];
  if (input.origin !== undefined) {
    const origin = parseAddressableNsiteAddress(input.origin);
    if (!origin) throw new Error('Snapshot origin must reference a kind 15128 or 35128 nsite');
    tags.push(['A', `${origin.kind}:${origin.pubkey}:${origin.dTag}`]);
  }
  for (const entry of paths) tags.push(['path', entry.path, entry.sha256]);
  const rest = buildManifestTail({
    paths,
    title: input.title,
    description: input.description,
    servers: input.servers,
    apps: input.apps,
    source: input.source,
  }, paths, aggregateHash);
  tags.push(...rest);
  return {
    kind: NSITE_SNAPSHOT_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseNsiteManifest(event: unknown): NsiteManifest | null {
  if (!isRecord(event)) return null;
  if (event.kind !== NSITE_ROOT_KIND && event.kind !== NSITE_NAMED_KIND && event.kind !== NSITE_SNAPSHOT_KIND) return null;
  if (!validateTagsBounds(event.tags)) return null;
  if (typeof event.content !== 'string' || event.content.length > 4096) return null;
  if (typeof event.created_at !== 'number' || !Number.isInteger(event.created_at) || event.created_at < 0) return null;
  const tags = event.tags;
  const kind = event.kind;

  let identifier: string | undefined;
  const dTags = tagsNamed(tags, 'd');
  if (kind === NSITE_NAMED_KIND) {
    if (dTags.length !== 1 || dTags[0].length !== 2 || !isValidNamedSiteIdentifier(dTags[0][1])) return null;
    identifier = dTags[0][1];
  } else if (dTags.length > 0) {
    return null;
  }

  const paths = parsePathTags(tags);
  if (!paths) return null;
  const aggregateHash = computeAggregateHash(paths);

  const xTags = tagsNamed(tags, 'x');
  let declaredAggregateHash: string | undefined;
  if (xTags.length > 1) return null;
  if (xTags.length === 1) {
    const tag = xTags[0];
    if (tag.length !== 3 || tag[2] !== 'aggregate') return null;
    const hash = normalizeSha256Hex(tag[1]);
    if (!hash || hash !== aggregateHash) return null;
    declaredAggregateHash = hash;
  }
  if (kind === NSITE_SNAPSHOT_KIND && xTags.length !== 1) return null;

  const aTags = tagsNamed(tags, 'a');
  const originTags = tagsNamed(tags, 'A');
  const lineage: { parent?: string; origin?: string } = {};
  if (kind === NSITE_SNAPSHOT_KIND) {
    if (aTags.length !== 1 || originTags.length > 1) return null;
  } else {
    if (aTags.length !== originTags.length || aTags.length > 1) return null;
  }
  if (aTags.length === 1) {
    if (aTags[0].length !== 2) return null;
    const parent = parseAddressableNsiteAddress(aTags[0][1]);
    if (!parent) return null;
    lineage.parent = `${parent.kind}:${parent.pubkey}:${parent.dTag}`;
  }
  if (originTags.length === 1) {
    if (originTags[0].length !== 2) return null;
    const origin = parseAddressableNsiteAddress(originTags[0][1]);
    if (!origin) return null;
    lineage.origin = `${origin.kind}:${origin.pubkey}:${origin.dTag}`;
  }

  const sourceTags = tagsNamed(tags, 'source');
  if (sourceTags.length > 1) return null;
  let source: string | undefined;
  if (sourceTags.length === 1) {
    if (sourceTags[0].length !== 2 || !isValidNsiteSourceUrl(sourceTags[0][1])) return null;
    source = sourceTags[0][1].trim();
  }

  const servers: string[] = [];
  for (const tag of tagsNamed(tags, 'server')) {
    if (tag.length !== 2) return null;
    const server = normalizeBlossomServerUrl(tag[1]);
    if (!server) return null;
    if (!servers.includes(server)) servers.push(server);
    if (servers.length > 20) return null;
  }

  const apps: NsiteAppRef[] = [];
  for (const tag of tagsNamed(tags, 'app')) {
    const app = parseAppTag(tag);
    if (!app) return null;
    apps.push(app);
    if (apps.length > 50) return null;
  }

  const titleTag = tagsNamed(tags, 'title')[0];
  const descriptionTag = tagsNamed(tags, 'description')[0];
  const title = titleTag ? cleanProfileText(titleTag[1], 200) : '';
  const description = descriptionTag ? cleanProfileText(descriptionTag[1], 1000) : '';

  const manifest: NsiteManifest = {
    kind,
    paths,
    aggregateHash,
    servers,
    apps,
    lineage,
    createdAt: event.created_at,
  };
  if (identifier) manifest.identifier = identifier;
  if (declaredAggregateHash) manifest.declaredAggregateHash = declaredAggregateHash;
  if (title) manifest.title = title;
  if (description) manifest.description = description;
  if (source) manifest.source = source;
  if (typeof event.id === 'string' && /^[0-9a-f]{64}$/i.test(event.id)) manifest.id = event.id.toLowerCase();
  if (typeof event.pubkey === 'string' && /^[0-9a-f]{64}$/i.test(event.pubkey)) manifest.pubkey = event.pubkey.toLowerCase();
  return manifest;
}

// ── Base36 and canonical host helpers ─────────────────────────────

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function bigIntToBytes32(value: bigint): Uint8Array | null {
  if (value < 0n || value >= (1n << 256n)) return null;
  const bytes = new Uint8Array(32);
  let remaining = value;
  for (let i = 31; i >= 0; i -= 1) {
    bytes[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}

/** Encode a 32-byte value as a 50-character lowercase base36 label. */
export function bytesToBase36Fixed32(bytes: Uint8Array): string | null {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) return null;
  const encoded = bytesToBigInt(bytes).toString(36);
  if (encoded.length > 50) return null;
  return encoded.padStart(50, '0');
}

export function base36ToBytes32(label: string): Uint8Array | null {
  if (typeof label !== 'string' || !/^[0-9a-z]{50}$/.test(label)) return null;
  let value = 0n;
  for (const char of label) {
    const digit = BASE36.indexOf(char);
    if (digit === -1) return null;
    value = value * 36n + BigInt(digit);
  }
  return bigIntToBytes32(value);
}

export function pubkeyToBase36(pubkeyHex: string): string | null {
  if (!isHex64(pubkeyHex)) return null;
  try {
    return bytesToBase36Fixed32(hexToBytes(pubkeyHex.toLowerCase()));
  } catch {
    return null;
  }
}

export function base36ToPubkey(label: string): string | null {
  const bytes = base36ToBytes32(label);
  return bytes ? bytesToHex(bytes) : null;
}

export function eventIdToBase36(eventIdHex: string): string | null {
  return pubkeyToBase36(eventIdHex);
}

export function base36ToEventId(label: string): string | null {
  return base36ToPubkey(label);
}

export function rootSiteLabel(pubkeyHex: string): string | null {
  if (!isHex64(pubkeyHex)) return null;
  return nip19.npubEncode(pubkeyHex.toLowerCase());
}

export function namedSiteLabel(pubkeyHex: string, identifier: string): string | null {
  const b36 = pubkeyToBase36(pubkeyHex);
  if (!b36 || !isValidNamedSiteIdentifier(identifier)) return null;
  const label = `${b36}${identifier}`;
  return label.length <= 63 ? label : null;
}

export function snapshotLabel(snapshotEventIdHex: string): string | null {
  const b36 = eventIdToBase36(snapshotEventIdHex);
  return b36 ? `v${b36}` : null;
}

function normalizeHost(host: string): string | null {
  const cleaned = host.trim().toLowerCase().replace(/\.$/, '');
  if (!cleaned || cleaned.length > 253) return null;
  if (!/^[a-z0-9.-]+$/.test(cleaned)) return null;
  if (cleaned.split('.').some((part) => !part || part.length > 63 || part.startsWith('-') || part.endsWith('-'))) return null;
  return cleaned;
}

export function canonicalNsiteUrl(label: string, host = NSITE_DEFAULT_HOST): string | null {
  if (!label || label.length > 63 || !/^[a-z0-9-]+$/.test(label) || label.startsWith('-') || label.endsWith('-')) return null;
  const normalizedHost = normalizeHost(host);
  if (!normalizedHost) return null;
  return `https://${label}.${normalizedHost}`;
}

export function rootSiteUrl(pubkeyHex: string, host = NSITE_DEFAULT_HOST): string | null {
  const label = rootSiteLabel(pubkeyHex);
  return label ? canonicalNsiteUrl(label, host) : null;
}

export function namedSiteUrl(pubkeyHex: string, identifier: string, host = NSITE_DEFAULT_HOST): string | null {
  const label = namedSiteLabel(pubkeyHex, identifier);
  return label ? canonicalNsiteUrl(label, host) : null;
}

export function snapshotUrl(snapshotEventIdHex: string, host = NSITE_DEFAULT_HOST): string | null {
  const label = snapshotLabel(snapshotEventIdHex);
  return label ? canonicalNsiteUrl(label, host) : null;
}

export function nsiteUrlForManifest(manifest: NsiteManifest, host = NSITE_DEFAULT_HOST): string | null {
  if (manifest.kind === NSITE_ROOT_KIND) {
    return manifest.pubkey ? rootSiteUrl(manifest.pubkey, host) : null;
  }
  if (manifest.kind === NSITE_NAMED_KIND) {
    return manifest.pubkey && manifest.identifier ? namedSiteUrl(manifest.pubkey, manifest.identifier, host) : null;
  }
  return manifest.id ? snapshotUrl(manifest.id, host) : null;
}

export function parseNsiteLabel(label: string): NsiteLabel | null {
  if (typeof label !== 'string') return null;
  const normalized = label.trim().toLowerCase().replace(/\.$/, '');
  if (!normalized || normalized.length > 63 || !/^[a-z0-9-]+$/.test(normalized)) return null;

  if (normalized.startsWith('npub1')) {
    try {
      const decoded = nip19.decode(normalized);
      if (decoded.type === 'npub' && isHex64(decoded.data)) {
        return { type: 'root', pubkey: decoded.data.toLowerCase(), npub: normalized };
      }
    } catch {
      // Fall through to the label rules when it is not a valid npub.
    }
  }
  if (/^v[0-9a-z]{50}$/.test(normalized)) {
    const snapshotIdB36 = normalized.slice(1);
    const eventId = base36ToEventId(snapshotIdB36);
    if (eventId) return { type: 'snapshot', eventId, snapshotIdB36 };
    return null;
  }
  if (/^[0-9a-z]{50}[a-z0-9-]{1,13}$/.test(normalized) && !normalized.endsWith('-')) {
    const pubkeyB36 = normalized.slice(0, 50);
    const dTag = normalized.slice(50);
    if (!isValidNamedSiteIdentifier(dTag)) return null;
    const pubkey = base36ToPubkey(pubkeyB36);
    if (pubkey) return { type: 'named', pubkey, dTag, pubkeyB36 };
  }
  return null;
}

export function parseNsiteHostname(hostname: string, baseDomain = NSITE_DEFAULT_HOST): NsiteLabel | null {
  if (typeof hostname !== 'string') return null;
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  const base = normalizeHost(baseDomain);
  if (!base || !host || host === base) return null;
  const suffix = `.${base}`;
  if (!host.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  if (!label || label.includes('.')) return null;
  return parseNsiteLabel(label);
}

function hasFilename(path: string): boolean {
  const last = path.slice(path.lastIndexOf('/') + 1);
  return /^[^/]+\.[^/.]+$/.test(last);
}

export function resolveNsitePath(
  paths: readonly NsitePathEntry[],
  requestPath: string,
): NsitePathResolution | null {
  if (typeof requestPath !== 'string' || requestPath.length > 2048) return null;
  let raw = (requestPath.split(/[?#]/)[0] || '/');
  if (!raw.startsWith('/')) raw = `/${raw}`;
  if (hasControlChars(raw) || raw.includes('\\')) return null;
  const segments = raw.slice(1).split('/');
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;

  const map = new Map<string, string>();
  for (const entry of paths) {
    if (!isValidNsitePath(entry.path)) continue;
    const hash = normalizeSha256Hex(entry.sha256);
    if (hash) map.set(entry.path, hash);
  }

  let candidate = raw;
  let indexFallback = false;
  if (!hasFilename(candidate)) {
    if (!candidate.endsWith('/')) candidate += '/';
    candidate += 'index.html';
    indexFallback = true;
  }
  const exactHash = map.get(candidate);
  if (exactHash) {
    return {
      requestedPath: raw,
      resolvedPath: candidate,
      sha256: exactHash,
      fallback: indexFallback ? 'index' : 'exact',
    };
  }
  const notFoundHash = map.get('/404.html');
  if (notFoundHash) {
    return {
      requestedPath: raw,
      resolvedPath: '/404.html',
      sha256: notFoundHash,
      fallback: '404',
    };
  }
  return null;
}
