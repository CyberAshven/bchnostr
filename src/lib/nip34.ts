// NIP-34 git stuff.
// Kinds: 30617 repo announcement, 30618 repo state, 1617 patch, 1618 PR,
// 1619 PR update, 1621 issue, 1630-1633 statuses, 10317 grasp list.

import { nip19 } from 'nostr-tools';

export const REPO_ANNOUNCEMENT_KIND = 30617;
export const REPO_STATE_KIND = 30618;
export const PATCH_KIND = 1617;
export const PR_KIND = 1618;
export const PR_UPDATE_KIND = 1619;
export const ISSUE_KIND = 1621;
export const STATUS_OPEN_KIND = 1630;
export const STATUS_APPLIED_KIND = 1631;
export const STATUS_CLOSED_KIND = 1632;
export const STATUS_DRAFT_KIND = 1633;
export const GRASP_LIST_KIND = 10317;

export const STATUS_KINDS = [STATUS_OPEN_KIND, STATUS_APPLIED_KIND, STATUS_CLOSED_KIND, STATUS_DRAFT_KIND] as const;
export type StatusKind = typeof STATUS_KINDS[number];

export const PATCH_MAX_BYTES = 60 * 1024;
export const GIT_MAX_CONTENT = 64 * 1024;
export const GIT_MAX_TAGS = 100;
export const GIT_MAX_MAINTAINERS = 30;
export const GIT_MAX_TOPICS = 20;
const PARSE_MAX_TAGS = 400;

const HEX64 = /^[0-9a-f]{64}$/i;
const COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const RELAY_RE = /^wss?:\/\/[^\s]+$/i;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export interface RepoAddress {
  pubkey: string;
  d: string;
}

export interface Nip34Template {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

export function isValidRepoDTag(slug: string): boolean {
  return typeof slug === 'string'
    && slug.length >= 1
    && slug.length <= 64
    && /^[a-z0-9][a-z0-9._-]*$/.test(slug)
    && !slug.includes('..');
}

export function isValidCommit(value: string): boolean {
  return typeof value === 'string' && COMMIT_RE.test(value);
}

export function isValidHex64(value: string): boolean {
  return typeof value === 'string' && HEX64.test(value);
}

export function isValidWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !/\s/.test(value);
  } catch {
    return false;
  }
}

export function isValidRelayUrl(value: string): boolean {
  return typeof value === 'string' && RELAY_RE.test(value.trim());
}

export function isValidCloneUrl(value: string): boolean {
  if (typeof value !== 'string' || !value.trim() || /\s/.test(value.trim())) return false;
  const trimmed = value.trim();
  if (trimmed.startsWith('nostr://')) return parseNostrCloneUrl(trimmed) !== null;
  if (/^git@[A-Za-z0-9.-]+:[^\s]+$/.test(trimmed)) return true;
  try {
    const url = new URL(trimmed);
    return ['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol) && !!url.hostname;
  } catch {
    return false;
  }
}

export function repoAddress(pubkey: string, d: string): string {
  if (!HEX64.test(pubkey)) throw new Error('Repo owner pubkey must be 64 hex characters');
  if (!isValidRepoDTag(d)) throw new Error('Repo d tag must be a kebab-case slug (1-64 chars)');
  return `${REPO_ANNOUNCEMENT_KIND}:${pubkey.toLowerCase()}:${d}`;
}

export function parseRepoAddress(value: string): RepoAddress | null {
  const match = /^(\d+):([0-9a-f]{64}):([^\s]+)$/i.exec(String(value || '').trim());
  if (!match || Number(match[1]) !== REPO_ANNOUNCEMENT_KIND) return null;
  if (!HEX64.test(match[2]) || !isValidRepoDTag(match[3])) return null;
  return { pubkey: match[2].toLowerCase(), d: match[3] };
}

export function repoAddressString(repo: RepoAddress): string {
  return repoAddress(repo.pubkey, repo.d);
}

function cleanString(value: string | undefined, max: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  const cleaned = value.replace(/[\r\n]+/g, ' ').trim();
  if (cleaned.length > max) throw new Error(`${label} is too long`);
  return cleaned || undefined;
}

function cleanHexList(values: string[] | undefined, max: number, label: string): string[] {
  if (!values) return [];
  if (!Array.isArray(values)) throw new Error(`${label} must be an array`);
  const out: string[] = [];
  for (const value of values) {
    if (!HEX64.test(value)) throw new Error(`${label} must contain 64 hex characters`);
    const lower = value.toLowerCase();
    if (!out.includes(lower)) out.push(lower);
  }
  if (out.length > max) throw new Error(`Too many ${label}`);
  return out;
}

function cleanUrls(values: string[] | undefined, max: number, validator: (v: string) => boolean, label: string): string[] {
  if (!values) return [];
  if (!Array.isArray(values)) throw new Error(`${label} must be an array`);
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const value = raw.trim();
    if (!validator(value)) throw new Error(`Invalid ${label}: ${value}`);
    const lower = value.toLowerCase();
    if (!out.some((u) => u.toLowerCase() === lower)) out.push(value);
    if (out.length > max) throw new Error(`Too many ${label}`);
  }
  return out;
}

function cleanLabels(values: string[] | undefined, max = 20): string[] {
  if (!values) return [];
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.replace(/^#/, '').trim().slice(0, 50);
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
    if (out.length >= max) break;
  }
  return out;
}

/** Sanitize untrusted event tags without throwing; caps tag count. */
function sanitizeTags(tags: unknown): string[][] {
  if (!Array.isArray(tags)) return [];
  const out: string[][] = [];
  for (const tag of tags) {
    if (out.length >= PARSE_MAX_TAGS) break;
    if (!Array.isArray(tag) || tag.length === 0) continue;
    if (!tag.every((value) => typeof value === 'string')) continue;
    out.push(tag as string[]);
  }
  return out;
}

/** Parse-safe string cleanup: never throws, truncates to max. */
function parseCleanString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[\r\n]+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > max ? cleaned.slice(0, max).trim() : cleaned;
}

/** Merge repo relay hints with the user's write relays without replacing them. */
export function mergeRepoRelays(
  repoRelays: readonly string[] | undefined,
  userRelays: readonly string[] | undefined,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const all = [...(userRelays || []), ...(repoRelays || [])];
  for (const raw of all) {
    if (typeof raw !== 'string') continue;
    const url = raw.trim();
    if (!url || !isValidRelayUrl(url)) continue;
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

function cleanRepoInput(input: { repo?: string; repoOwner?: string }): { repo: RepoAddress; address: string; owner: string } {
  const parsed = parseRepoAddress(input.repo || '');
  if (!parsed) throw new Error('Repo address must be 30617:<owner-pubkey>:<d>');
  const owner = parsed.pubkey;
  if (input.repoOwner !== undefined && input.repoOwner.toLowerCase() !== owner) {
    throw new Error('Repo owner must match the repo address pubkey');
  }
  return { repo: parsed, address: repoAddressString(parsed), owner };
}

function isValidRefName(name: string): boolean {
  if (typeof name !== 'string' || !name || name.length > 200) return false;
  if (hasControlChars(name) || /[\s~^:?*[\\]/.test(name)) return false;
  if (name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.includes('//') || name.includes('..') || name.includes('@{')) return false;
  return true;
}

// ── Repository announcements (kind 30617) ────────────────────────────

export interface RepoForkRef {
  reference: string;
  relay?: string;
  author?: string;
}

export interface RepoAnnouncementInput {
  d: string;
  name?: string;
  description?: string;
  web?: string[];
  clone?: string[];
  relays?: string[];
  euc?: string;
  maintainers?: string[];
  forkOf?: RepoForkRef;
  topics?: string[];
  createdAt?: number;
}

export interface ParsedRepoAnnouncement {
  kind: typeof REPO_ANNOUNCEMENT_KIND;
  pubkey: string;
  d: string;
  address: string;
  name: string;
  description: string;
  web: string[];
  clone: string[];
  relays: string[];
  euc?: string;
  maintainers: string[];
  forkOf?: RepoForkRef;
  topics: string[];
  createdAt: number;
  id?: string;
}

function validateForkReference(value: string): boolean {
  if (typeof value !== 'string' || !value.trim() || /\s/.test(value)) return false;
  const parts = value.split('|');
  if (parts.length > 2) return false;
  let ok = false;
  for (const part of parts) {
    if (!part) continue;
    if (parseRepoAddress(part)) ok = true;
    else if (isValidWebUrl(part)) ok = true;
    else return false;
  }
  return ok;
}

export function buildRepoAnnouncementTemplate(input: RepoAnnouncementInput): Nip34Template {
  if (!input || typeof input !== 'object') throw new Error('Repo announcement input is required');
  if (!isValidRepoDTag(input.d)) throw new Error('Repo d tag must be a kebab-case slug (1-64 chars)');
  const name = cleanString(input.name, 200, 'Repo name');
  const description = cleanString(input.description, 2000, 'Repo description');
  const tags: string[][] = [['d', input.d]];
  if (name) tags.push(['name', name]);
  if (description) tags.push(['description', description]);
  const web = cleanUrls(input.web, 10, isValidWebUrl, 'web URL');
  for (const url of web) tags.push(['web', url]);
  const clone = cleanUrls(input.clone, 20, isValidCloneUrl, 'clone URL');
  for (const url of clone) tags.push(['clone', url]);
  const relays = cleanUrls(input.relays, 20, isValidRelayUrl, 'relay URL');
  for (const relay of relays) tags.push(['relays', relay]);
  if (input.euc !== undefined) {
    if (!isValidCommit(input.euc)) throw new Error('EUC must be a 40 or 64 char commit id');
    tags.push(['r', input.euc.toLowerCase(), 'euc']);
  }
  const maintainers = cleanHexList(input.maintainers, 30, 'maintainer pubkeys');
  if (maintainers.length > 0) tags.push(['maintainers', ...maintainers]);
  if (input.forkOf) {
    if (!validateForkReference(input.forkOf.reference)) throw new Error('Invalid fork reference');
    const uTag = ['u', input.forkOf.reference.trim()];
    if (input.forkOf.relay) {
      if (!isValidRelayUrl(input.forkOf.relay)) throw new Error('Invalid fork relay URL');
      uTag.push(input.forkOf.relay.trim());
    }
    if (input.forkOf.author) {
      if (!HEX64.test(input.forkOf.author)) throw new Error('Invalid fork author pubkey');
      if (uTag.length === 2) uTag.push('');
      uTag.push(input.forkOf.author.toLowerCase());
    }
    tags.push(uTag);
  }
  const topics = cleanLabels(input.topics, 20).map((t) => t.toLowerCase());
  for (const topic of [...new Set(topics)]) tags.push(['t', topic]);
  return {
    kind: REPO_ANNOUNCEMENT_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseRepoAnnouncement(event: {
  kind?: number;
  tags?: string[][];
  content?: string;
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedRepoAnnouncement | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== REPO_ANNOUNCEMENT_KIND) return null;
  if (!Array.isArray(event.tags)) return null;
  if (typeof event.pubkey !== 'string' || !HEX64.test(event.pubkey)) return null;
  const tags = sanitizeTags(event.tags);
  const d = tags.find((t) => t[0] === 'd')?.[1] || '';
  if (!isValidRepoDTag(d)) return null;
  const pubkey = event.pubkey.toLowerCase();
  const name = parseCleanString(tags.find((t) => t[0] === 'name')?.[1], 200) || d;
  const descriptionRaw = tags.find((t) => t[0] === 'description')?.[1] || '';
  const description = descriptionRaw.replace(/[\r\n]+/g, ' ').trim().slice(0, 2000);
  const web = tags.filter((t) => t[0] === 'web' && t[1] && isValidWebUrl(t[1])).map((t) => t[1]).slice(0, 10);
  const clone = tags.filter((t) => t[0] === 'clone' && t[1] && isValidCloneUrl(t[1])).map((t) => t[1]).slice(0, 20);
  const relays = tags.filter((t) => t[0] === 'relays' && t[1] && isValidRelayUrl(t[1])).map((t) => t[1].trim()).slice(0, 20);
  const euc = tags.filter((t) => t[0] === 'r' && t[2] === 'euc' && t[1] && isValidCommit(t[1])).map((t) => t[1].toLowerCase())[0];
  const maintainers: string[] = [];
  for (const tag of tags) {
    if (tag[0] !== 'maintainers') continue;
    for (const value of tag.slice(1)) {
      if (maintainers.length >= GIT_MAX_MAINTAINERS) break;
      if (HEX64.test(value) && !maintainers.includes(value.toLowerCase())) maintainers.push(value.toLowerCase());
    }
    if (maintainers.length >= GIT_MAX_MAINTAINERS) break;
  }
  const uTag = tags.find((t) => t[0] === 'u' && t[1]);
  let forkOf: RepoForkRef | undefined;
  if (uTag && validateForkReference(uTag[1])) {
    forkOf = { reference: uTag[1].trim() };
    if (uTag[2] && isValidRelayUrl(uTag[2])) forkOf.relay = uTag[2].trim();
    if (uTag[3] && HEX64.test(uTag[3])) forkOf.author = uTag[3].toLowerCase();
  }
  const topics: string[] = [];
  for (const tag of tags) {
    if (tag[0] === 't' && tag[1]) {
      const topic = tag[1].trim().toLowerCase().slice(0, 50);
      if (topic && !topics.includes(topic)) topics.push(topic);
      if (topics.length >= GIT_MAX_TOPICS) break;
    }
  }
  return {
    kind: REPO_ANNOUNCEMENT_KIND,
    pubkey,
    d,
    address: `${REPO_ANNOUNCEMENT_KIND}:${pubkey}:${d}`,
    name,
    description,
    web,
    clone,
    relays,
    ...(euc ? { euc } : {}),
    maintainers,
    ...(forkOf ? { forkOf } : {}),
    topics,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

// ── Repository state (kind 30618) ────────────────────────────────────

export interface RepoRefInput {
  type: 'heads' | 'tags';
  name: string;
  commit: string;
}

export interface RepoStateInput {
  d: string;
  head?: string;
  refs?: RepoRefInput[];
  createdAt?: number;
}

export interface RepoRef {
  type: 'heads' | 'tags';
  name: string;
  commit: string;
}

export interface ParsedRepoState {
  kind: typeof REPO_STATE_KIND;
  d: string;
  head?: string;
  refs: RepoRef[];
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export function buildRepoStateTemplate(input: RepoStateInput): Nip34Template {
  if (!input || typeof input !== 'object') throw new Error('Repo state input is required');
  if (!isValidRepoDTag(input.d)) throw new Error('Repo d tag must be a kebab-case slug (1-64 chars)');
  const tags: string[][] = [['d', input.d]];
  if (input.head !== undefined) {
    if (!isValidRefName(input.head)) throw new Error('Invalid HEAD branch name');
    tags.push(['HEAD', `ref: refs/heads/${input.head}`]);
  }
  if (input.refs) {
    if (!Array.isArray(input.refs)) throw new Error('Repo refs must be an array');
    if (input.refs.length > 500) throw new Error('Too many repo refs');
    for (const ref of input.refs) {
      if (ref.type !== 'heads' && ref.type !== 'tags') throw new Error('Ref type must be heads or tags');
      if (!isValidRefName(ref.name)) throw new Error(`Invalid ref name: ${ref.name}`);
      if (!isValidCommit(ref.commit)) throw new Error(`Invalid commit id for ${ref.name}`);
      tags.push([`refs/${ref.type}/${ref.name}`, ref.commit.toLowerCase()]);
    }
  }
  return {
    kind: REPO_STATE_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseRepoState(event: {
  kind?: number;
  tags?: string[][];
  content?: string;
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedRepoState | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== REPO_STATE_KIND || !Array.isArray(event.tags)) return null;
  const tags = sanitizeTags(event.tags);
  const d = tags.find((t) => t[0] === 'd')?.[1] || '';
  if (!isValidRepoDTag(d)) return null;
  const headTag = tags.find((t) => t[0] === 'HEAD')?.[1];
  let head: string | undefined;
  if (headTag) {
    const match = /^ref: refs\/heads\/(.+)$/.exec(headTag);
    if (match && isValidRefName(match[1])) head = match[1];
  }
  const refs: RepoRef[] = [];
  for (const tag of tags) {
    if (tag.length < 2) continue;
    let type: 'heads' | 'tags' | null = null;
    let name = '';
    if (tag[0].startsWith('refs/heads/')) { type = 'heads'; name = tag[0].slice('refs/heads/'.length); }
    else if (tag[0].startsWith('refs/tags/')) { type = 'tags'; name = tag[0].slice('refs/tags/'.length); }
    if (!type || !isValidRefName(name) || !isValidCommit(tag[1])) continue;
    if (refs.length >= 500) break;
    refs.push({ type, name, commit: tag[1].toLowerCase() });
  }
  return {
    kind: REPO_STATE_KIND,
    d,
    ...(head ? { head } : {}),
    refs,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && HEX64.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

// ── Patches (kind 1617) ──────────────────────────────────────────────

export interface PatchCommitter {
  name: string;
  email: string;
  timestamp: number;
  timezoneOffset: number;
}

export interface PatchInput {
  repo: string;
  repoOwner?: string;
  repoEuc?: string;
  recipients?: string[];
  root?: boolean;
  rootRevision?: boolean;
  commit?: string;
  parentCommit?: string;
  pgpSig?: string;
  committer?: PatchCommitter;
  replyTo?: string;
  content: string;
  createdAt?: number;
}

export interface ParsedPatch {
  kind: typeof PATCH_KIND;
  repo: RepoAddress;
  repoAddress: string;
  repoOwner: string;
  repoEuc?: string;
  commit?: string;
  parentCommit?: string;
  pgpSig?: string;
  committer?: PatchCommitter;
  recipients: string[];
  root: boolean;
  rootRevision: boolean;
  replyTo?: string;
  content: string;
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function cleanCommitter(committer: PatchCommitter): string[] {
  if (!committer || typeof committer !== 'object') throw new Error('Invalid committer');
  const name = cleanString(committer.name, 100, 'Committer name');
  if (!name) throw new Error('Committer name is required');
  const email = cleanString(committer.email, 200, 'Committer email');
  if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('Invalid committer email');
  if (!Number.isInteger(committer.timestamp) || committer.timestamp < 0) throw new Error('Invalid committer timestamp');
  if (!Number.isInteger(committer.timezoneOffset) || Math.abs(committer.timezoneOffset) > 1440) {
    throw new Error('Invalid committer timezone offset');
  }
  return ['committer', name, email, String(committer.timestamp), String(committer.timezoneOffset)];
}

export function buildPatchTemplate(input: PatchInput): Nip34Template {
  if (!input || typeof input !== 'object') throw new Error('Patch input is required');
  if (typeof input.content !== 'string' || !input.content.trim()) throw new Error('Patch content is required');
  if (byteLength(input.content) > PATCH_MAX_BYTES) throw new Error('Patch content exceeds 60 KiB');
  const { address, owner } = cleanRepoInput(input);
  const tags: string[][] = [['a', address]];
  if (input.repoEuc !== undefined) {
    if (!isValidCommit(input.repoEuc)) throw new Error('EUC must be a commit id');
    tags.push(['r', input.repoEuc.toLowerCase()]);
  }
  const recipients = cleanHexList(input.recipients, 20, 'recipient pubkeys').filter((p) => p !== owner);
  tags.push(['p', owner]);
  for (const recipient of recipients) tags.push(['p', recipient]);
  if (input.root) tags.push(['t', 'root']);
  if (input.rootRevision) tags.push(['t', 'root-revision']);
  if (input.commit !== undefined) {
    if (!isValidCommit(input.commit)) throw new Error('Commit id must be 40 or 64 hex characters');
    tags.push(['commit', input.commit.toLowerCase()]);
    tags.push(['r', input.commit.toLowerCase()]);
  }
  if (input.parentCommit !== undefined) {
    if (!isValidCommit(input.parentCommit)) throw new Error('Parent commit id must be 40 or 64 hex characters');
    tags.push(['parent-commit', input.parentCommit.toLowerCase()]);
  }
  if (input.pgpSig !== undefined) {
    if (typeof input.pgpSig !== 'string' || input.pgpSig.length > 10000) throw new Error('Invalid commit PGP signature');
    tags.push(['commit-pgp-sig', input.pgpSig]);
  }
  if (input.committer) tags.push(cleanCommitter(input.committer));
  if (input.replyTo !== undefined) {
    if (!HEX64.test(input.replyTo)) throw new Error('Reply target event id must be 64 hex characters');
    tags.push(['e', input.replyTo.toLowerCase(), '', 'reply']);
  }
  if (tags.length > GIT_MAX_TAGS) throw new Error('Too many patch tags');
  return { kind: PATCH_KIND, content: input.content, tags, created_at: input.createdAt ?? Math.floor(Date.now() / 1000) };
}

export function parsePatch(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedPatch | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== PATCH_KIND) return null;
  if (typeof event.content !== 'string' || !event.content.trim() || byteLength(event.content) > PATCH_MAX_BYTES) return null;
  if (!Array.isArray(event.tags)) return null;
  const tags = sanitizeTags(event.tags);
  const aTag = tags.find((t) => t[0] === 'a' && typeof t[1] === 'string');
  const repo = aTag ? parseRepoAddress(aTag[1]) : null;
  if (!repo) return null;
  const repoOwner = repo.pubkey;
  const repoAddress = `${REPO_ANNOUNCEMENT_KIND}:${repo.pubkey}:${repo.d}`;
  const pTags = tags.filter((t) => t[0] === 'p' && t[1] && HEX64.test(t[1])).map((t) => t[1].toLowerCase());
  const recipients = [...new Set(pTags)].filter((p) => p !== repoOwner).slice(0, 20);
  const root = tags.some((t) => t[0] === 't' && t[1] === 'root');
  const rootRevision = tags.some((t) => t[0] === 't' && t[1] === 'root-revision');
  const commitTag = tags.find((t) => t[0] === 'commit' && t[1] && isValidCommit(t[1]))?.[1].toLowerCase();
  const rTags = tags.filter((t) => t[0] === 'r' && t[1] && isValidCommit(t[1])).map((t) => t[1].toLowerCase());
  let commit = commitTag;
  if (!commit && rTags.length > 0) {
    // With two r tags the second is the current commit; with one, it is the euc.
    commit = rTags.length > 1 ? rTags[rTags.length - 1] : undefined;
  }
  const repoEuc = rTags.find((r) => r !== commit);
  const parentTag = tags.find((t) => t[0] === 'parent-commit' && t[1] && isValidCommit(t[1]))?.[1].toLowerCase();
  const pgpTag = tags.find((t) => t[0] === 'commit-pgp-sig')?.[1];
  let committer: PatchCommitter | undefined;
  const committerTag = tags.find((t) => t[0] === 'committer' && t.length >= 5);
  if (committerTag) {
    const ts = Number(committerTag[3]);
    const tz = Number(committerTag[4]);
    if (committerTag[1] && committerTag[2] && Number.isInteger(ts) && ts >= 0 && Number.isInteger(tz) && Math.abs(tz) <= 1440) {
      committer = {
        name: committerTag[1].slice(0, 100),
        email: committerTag[2].slice(0, 200),
        timestamp: ts,
        timezoneOffset: tz,
      };
    }
  }
  const replyTag = tags.find((t) => t[0] === 'e' && t[1] && HEX64.test(t[1]) && (t[3] === 'reply' || t[3] === undefined));
  return {
    kind: PATCH_KIND,
    repo,
    repoAddress,
    repoOwner,
    ...(repoEuc ? { repoEuc } : {}),
    ...(commit ? { commit } : {}),
    ...(parentTag ? { parentCommit: parentTag } : {}),
    ...(pgpTag !== undefined && pgpTag.length <= 10000 ? { pgpSig: pgpTag } : {}),
    ...(committer ? { committer } : {}),
    recipients,
    root,
    rootRevision,
    ...(replyTag ? { replyTo: replyTag[1].toLowerCase() } : {}),
    content: event.content,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && HEX64.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

// ── Pull requests (kind 1618) and updates (kind 1619) ────────────────

export interface PullRequestInput {
  repo: string;
  repoOwner?: string;
  repoEuc?: string;
  recipients?: string[];
  subject: string;
  labels?: string[];
  commit: string;
  clone: string[];
  branchName?: string;
  rootPatchEventId?: string;
  mergeBase?: string;
  content?: string;
  createdAt?: number;
}

export interface ParsedPullRequest {
  kind: typeof PR_KIND;
  repo: RepoAddress;
  repoAddress: string;
  repoOwner: string;
  repoEuc?: string;
  recipients: string[];
  subject: string;
  labels: string[];
  commit: string;
  clone: string[];
  branchName?: string;
  rootPatchEventId?: string;
  mergeBase?: string;
  content: string;
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export function buildPullRequestTemplate(input: PullRequestInput): Nip34Template {
  if (!input || typeof input !== 'object') throw new Error('Pull request input is required');
  const { address, owner } = cleanRepoInput(input);
  const subject = cleanString(input.subject, 200, 'PR subject');
  if (!subject) throw new Error('PR subject is required');
  if (!isValidCommit(input.commit)) throw new Error('PR commit must be 40 or 64 hex characters');
  const clone = cleanUrls(input.clone, 20, isValidCloneUrl, 'clone URL');
  if (clone.length === 0) throw new Error('At least one clone URL is required');
  const content = typeof input.content === 'string' ? input.content : '';
  if (content.length > GIT_MAX_CONTENT) throw new Error('PR content is too long');
  const tags: string[][] = [['a', address]];
  if (input.repoEuc !== undefined) {
    if (!isValidCommit(input.repoEuc)) throw new Error('EUC must be a commit id');
    tags.push(['r', input.repoEuc.toLowerCase()]);
  }
  tags.push(['p', owner]);
  for (const recipient of cleanHexList(input.recipients, 20, 'recipient pubkeys').filter((p) => p !== owner)) {
    tags.push(['p', recipient]);
  }
  tags.push(['subject', subject]);
  for (const label of cleanLabels(input.labels)) tags.push(['t', label]);
  tags.push(['c', input.commit.toLowerCase()]);
  for (const url of clone) tags.push(['clone', url]);
  if (input.branchName !== undefined) {
    if (!isValidRefName(input.branchName)) throw new Error('Invalid branch name');
    tags.push(['branch-name', input.branchName]);
  }
  if (input.rootPatchEventId !== undefined) {
    if (!HEX64.test(input.rootPatchEventId)) throw new Error('Root patch event id must be 64 hex characters');
    tags.push(['e', input.rootPatchEventId.toLowerCase()]);
  }
  if (input.mergeBase !== undefined) {
    if (!isValidCommit(input.mergeBase)) throw new Error('Merge base must be a commit id');
    tags.push(['merge-base', input.mergeBase.toLowerCase()]);
  }
  if (tags.length > GIT_MAX_TAGS) throw new Error('Too many PR tags');
  return { kind: PR_KIND, content, tags, created_at: input.createdAt ?? Math.floor(Date.now() / 1000) };
}

export function parsePullRequest(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedPullRequest | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== PR_KIND) return null;
  if (!Array.isArray(event.tags)) return null;
  if (event.content !== undefined && typeof event.content !== 'string') return null;
  const content = typeof event.content === 'string' ? event.content : '';
  if (content.length > GIT_MAX_CONTENT) return null;
  const tags = sanitizeTags(event.tags);
  const aTag = tags.find((t) => t[0] === 'a' && typeof t[1] === 'string');
  const repo = aTag ? parseRepoAddress(aTag[1]) : null;
  if (!repo) return null;
  const subjectRaw = tags.find((t) => t[0] === 'subject')?.[1];
  const subject = subjectRaw?.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  if (!subject) return null;
  const commit = tags.find((t) => t[0] === 'c' && t[1] && isValidCommit(t[1]))?.[1].toLowerCase();
  if (!commit) return null;
  const clone = tags.filter((t) => t[0] === 'clone' && t[1] && isValidCloneUrl(t[1])).map((t) => t[1]).slice(0, 20);
  if (clone.length === 0) return null;
  const pTags = tags.filter((t) => t[0] === 'p' && t[1] && HEX64.test(t[1])).map((t) => t[1].toLowerCase());
  const recipients = [...new Set(pTags)].filter((p) => p !== repo.pubkey).slice(0, 20);
  const branchRaw = tags.find((t) => t[0] === 'branch-name')?.[1];
  const branchName = branchRaw && isValidRefName(branchRaw) ? branchRaw : undefined;
  const rootPatch = tags.find((t) => t[0] === 'e' && t[1] && HEX64.test(t[1]))?.[1].toLowerCase();
  const mergeBaseRaw = tags.find((t) => t[0] === 'merge-base')?.[1];
  const mergeBase = mergeBaseRaw && isValidCommit(mergeBaseRaw) ? mergeBaseRaw.toLowerCase() : undefined;
  const eucRaw = tags.find((t) => t[0] === 'r' && t[1] && isValidCommit(t[1]))?.[1].toLowerCase();
  return {
    kind: PR_KIND,
    repo,
    repoAddress: `${REPO_ANNOUNCEMENT_KIND}:${repo.pubkey}:${repo.d}`,
    repoOwner: repo.pubkey,
    ...(eucRaw ? { repoEuc: eucRaw } : {}),
    recipients,
    subject,
    labels: tags.filter((t) => t[0] === 't' && t[1]).map((t) => t[1].slice(0, 50)).slice(0, 20),
    commit,
    clone,
    ...(branchName ? { branchName } : {}),
    ...(rootPatch ? { rootPatchEventId: rootPatch } : {}),
    ...(mergeBase ? { mergeBase } : {}),
    content,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && HEX64.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

export interface PrUpdateInput {
  repo: string;
  repoOwner?: string;
  repoEuc?: string;
  recipients?: string[];
  prEventId: string;
  prAuthor: string;
  commit: string;
  clone: string[];
  mergeBase?: string;
  content?: string;
  createdAt?: number;
}

export interface ParsedPrUpdate {
  kind: typeof PR_UPDATE_KIND;
  repo: RepoAddress;
  repoAddress: string;
  repoOwner: string;
  repoEuc?: string;
  recipients: string[];
  prEventId: string;
  prAuthor: string;
  commit: string;
  clone: string[];
  mergeBase?: string;
  content: string;
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export function buildPrUpdateTemplate(input: PrUpdateInput): Nip34Template {
  if (!input || typeof input !== 'object') throw new Error('PR update input is required');
  const { address, owner } = cleanRepoInput(input);
  if (!HEX64.test(input.prEventId)) throw new Error('PR event id must be 64 hex characters');
  if (!HEX64.test(input.prAuthor)) throw new Error('PR author pubkey must be 64 hex characters');
  if (!isValidCommit(input.commit)) throw new Error('PR update commit must be 40 or 64 hex characters');
  const clone = cleanUrls(input.clone, 20, isValidCloneUrl, 'clone URL');
  if (clone.length === 0) throw new Error('At least one clone URL is required');
  if (input.content !== undefined && (typeof input.content !== 'string' || input.content.length > 1024)) {
    throw new Error('PR update content must be at most 1024 characters');
  }
  const tags: string[][] = [['a', address]];
  if (input.repoEuc !== undefined) {
    if (!isValidCommit(input.repoEuc)) throw new Error('EUC must be a commit id');
    tags.push(['r', input.repoEuc.toLowerCase()]);
  }
  tags.push(['p', owner]);
  for (const recipient of cleanHexList(input.recipients, 20, 'recipient pubkeys').filter((p) => p !== owner)) {
    tags.push(['p', recipient]);
  }
  tags.push(['E', input.prEventId.toLowerCase()]);
  tags.push(['P', input.prAuthor.toLowerCase()]);
  tags.push(['c', input.commit.toLowerCase()]);
  for (const url of clone) tags.push(['clone', url]);
  if (input.mergeBase !== undefined) {
    if (!isValidCommit(input.mergeBase)) throw new Error('Merge base must be a commit id');
    tags.push(['merge-base', input.mergeBase.toLowerCase()]);
  }
  return {
    kind: PR_UPDATE_KIND,
    content: input.content || '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parsePrUpdate(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedPrUpdate | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== PR_UPDATE_KIND || !Array.isArray(event.tags)) return null;
  if (event.content !== undefined && (typeof event.content !== 'string' || event.content.length > 1024)) return null;
  const tags = sanitizeTags(event.tags);
  const aTag = tags.find((t) => t[0] === 'a' && typeof t[1] === 'string');
  const repo = aTag ? parseRepoAddress(aTag[1]) : null;
  if (!repo) return null;
  const prEventId = tags.find((t) => t[0] === 'E' && t[1] && HEX64.test(t[1]))?.[1].toLowerCase();
  const prAuthor = tags.find((t) => t[0] === 'P' && t[1] && HEX64.test(t[1]))?.[1].toLowerCase();
  if (!prEventId || !prAuthor) return null;
  const commit = tags.find((t) => t[0] === 'c' && t[1] && isValidCommit(t[1]))?.[1].toLowerCase();
  if (!commit) return null;
  const clone = tags.filter((t) => t[0] === 'clone' && t[1] && isValidCloneUrl(t[1])).map((t) => t[1]).slice(0, 20);
  if (clone.length === 0) return null;
  const pTags = tags.filter((t) => t[0] === 'p' && t[1] && HEX64.test(t[1])).map((t) => t[1].toLowerCase());
  const eucRaw = tags.find((t) => t[0] === 'r' && t[1] && isValidCommit(t[1]))?.[1].toLowerCase();
  const mergeBaseRaw = tags.find((t) => t[0] === 'merge-base')?.[1];
  return {
    kind: PR_UPDATE_KIND,
    repo,
    repoAddress: `${REPO_ANNOUNCEMENT_KIND}:${repo.pubkey}:${repo.d}`,
    repoOwner: repo.pubkey,
    ...(eucRaw ? { repoEuc: eucRaw } : {}),
    recipients: [...new Set(pTags)].filter((p) => p !== repo.pubkey).slice(0, 20),
    prEventId,
    prAuthor,
    commit,
    clone,
    ...(mergeBaseRaw && isValidCommit(mergeBaseRaw) ? { mergeBase: mergeBaseRaw.toLowerCase() } : {}),
    content: typeof event.content === 'string' ? event.content : '',
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && HEX64.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

// ── Issues (kind 1621) ───────────────────────────────────────────────

export interface IssueInput {
  repo: string;
  repoOwner?: string;
  repoEuc?: string;
  recipients?: string[];
  subject?: string;
  labels?: string[];
  content: string;
  createdAt?: number;
}

export interface ParsedIssue {
  kind: typeof ISSUE_KIND;
  repo: RepoAddress;
  repoAddress: string;
  repoOwner: string;
  repoEuc?: string;
  recipients: string[];
  subject?: string;
  labels: string[];
  content: string;
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export function buildIssueTemplate(input: IssueInput): Nip34Template {
  if (!input || typeof input !== 'object') throw new Error('Issue input is required');
  const { address, owner } = cleanRepoInput(input);
  if (typeof input.content !== 'string' || !input.content.trim()) throw new Error('Issue content is required');
  if (input.content.length > GIT_MAX_CONTENT) throw new Error('Issue content is too long');
  const subject = cleanString(input.subject, 200, 'Issue subject');
  const tags: string[][] = [['a', address]];
  if (input.repoEuc !== undefined) {
    if (!isValidCommit(input.repoEuc)) throw new Error('EUC must be a commit id');
    tags.push(['r', input.repoEuc.toLowerCase()]);
  }
  tags.push(['p', owner]);
  for (const recipient of cleanHexList(input.recipients, 20, 'recipient pubkeys').filter((p) => p !== owner)) {
    tags.push(['p', recipient]);
  }
  if (subject) tags.push(['subject', subject]);
  for (const label of cleanLabels(input.labels)) tags.push(['t', label]);
  return {
    kind: ISSUE_KIND,
    content: input.content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseIssue(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedIssue | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== ISSUE_KIND || !Array.isArray(event.tags)) return null;
  if (typeof event.content !== 'string' || event.content.length > GIT_MAX_CONTENT) return null;
  const tags = sanitizeTags(event.tags);
  const aTag = tags.find((t) => t[0] === 'a' && typeof t[1] === 'string');
  const repo = aTag ? parseRepoAddress(aTag[1]) : null;
  if (!repo) return null;
  const pTags = tags.filter((t) => t[0] === 'p' && t[1] && HEX64.test(t[1])).map((t) => t[1].toLowerCase());
  const subjectRaw = tags.find((t) => t[0] === 'subject')?.[1];
  const subject = subjectRaw?.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const eucRaw = tags.find((t) => t[0] === 'r' && t[1] && isValidCommit(t[1]))?.[1].toLowerCase();
  return {
    kind: ISSUE_KIND,
    repo,
    repoAddress: `${REPO_ANNOUNCEMENT_KIND}:${repo.pubkey}:${repo.d}`,
    repoOwner: repo.pubkey,
    ...(eucRaw ? { repoEuc: eucRaw } : {}),
    recipients: [...new Set(pTags)].filter((p) => p !== repo.pubkey).slice(0, 20),
    ...(subject ? { subject } : {}),
    labels: tags.filter((t) => t[0] === 't' && t[1]).map((t) => t[1].slice(0, 50)).slice(0, 20),
    content: event.content,
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && HEX64.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

// ── Statuses (kinds 1630-1633) ───────────────────────────────────────

export interface StatusInput {
  kind: StatusKind;
  rootEventId: string;
  revisionEventId?: string;
  repo?: string;
  repoOwner?: string;
  rootAuthor: string;
  revisionAuthor?: string;
  content?: string;
  appliedEventIds?: string[];
  mergeCommit?: string;
  appliedCommits?: string[];
  repoEuc?: string;
  relay?: string;
  createdAt?: number;
}

export interface ParsedStatus {
  kind: StatusKind;
  status: 'open' | 'applied' | 'closed' | 'draft';
  rootEventId: string;
  revisionEventId?: string;
  repository?: RepoAddress;
  pTags: string[];
  content: string;
  qEventIds: string[];
  mergeCommit?: string;
  appliedCommits: string[];
  repoEuc?: string;
  createdAt: number;
  pubkey?: string;
  id?: string;
}

export function isStatusKind(kind: number): kind is StatusKind {
  return (STATUS_KINDS as readonly number[]).includes(kind);
}

export function statusCode(kind: StatusKind): 'open' | 'applied' | 'closed' | 'draft' {
  switch (kind) {
    case STATUS_OPEN_KIND: return 'open';
    case STATUS_APPLIED_KIND: return 'applied';
    case STATUS_CLOSED_KIND: return 'closed';
    case STATUS_DRAFT_KIND: return 'draft';
  }
}

export function statusLabel(kind: StatusKind, rootKind?: number): string {
  switch (kind) {
    case STATUS_OPEN_KIND: return 'Open';
    case STATUS_APPLIED_KIND:
      if (rootKind === ISSUE_KIND) return 'Resolved';
      if (rootKind === PR_KIND) return 'Merged';
      return 'Applied';
    case STATUS_CLOSED_KIND: return 'Closed';
    case STATUS_DRAFT_KIND: return 'Draft';
  }
}

export function buildStatusTemplate(input: StatusInput): Nip34Template {
  if (!input || typeof input !== 'object') throw new Error('Status input is required');
  if (!isStatusKind(input.kind)) throw new Error('Status kind must be 1630-1633');
  if (!HEX64.test(input.rootEventId)) throw new Error('Root event id must be 64 hex characters');
  if (input.revisionEventId !== undefined && !HEX64.test(input.revisionEventId)) {
    throw new Error('Revision event id must be 64 hex characters');
  }
  if (!HEX64.test(input.rootAuthor)) throw new Error('Root author pubkey must be 64 hex characters');
  if (input.revisionAuthor !== undefined && !HEX64.test(input.revisionAuthor)) {
    throw new Error('Revision author pubkey must be 64 hex characters');
  }
  const content = typeof input.content === 'string' ? input.content : '';
  if (content.length > 16 * 1024) throw new Error('Status content is too long');
  const tags: string[][] = [['e', input.rootEventId.toLowerCase(), '', 'root']];
  if (input.revisionEventId) tags.push(['e', input.revisionEventId.toLowerCase(), '', 'reply']);
  const repo = input.repo ? parseRepoAddress(input.repo) : null;
  if (input.repo && !repo) throw new Error('Repo address must be 30617:<owner-pubkey>:<d>');
  const owner = input.repoOwner?.toLowerCase() || repo?.pubkey;
  if (owner && !HEX64.test(owner)) throw new Error('Repository owner pubkey must be 64 hex characters');
  if (repo && owner && owner !== repo.pubkey) throw new Error('Repository owner must match the repo address pubkey');
  const pValues: string[] = [];
  for (const value of [
    owner || repo?.pubkey,
    input.rootAuthor.toLowerCase(),
    input.revisionAuthor?.toLowerCase(),
  ]) {
    if (value && HEX64.test(value) && !pValues.includes(value)) pValues.push(value);
  }
  for (const value of pValues) tags.push(['p', value]);
  if (repo) {
    const aTag = ['a', repoAddressString(repo)];
    if (input.relay) {
      if (!isValidRelayUrl(input.relay)) throw new Error('Invalid status relay URL');
      aTag.push(input.relay.trim());
    }
    tags.push(aTag);
  }
  if (input.repoEuc !== undefined) {
    if (!isValidCommit(input.repoEuc)) throw new Error('EUC must be a commit id');
    tags.push(['r', input.repoEuc.toLowerCase()]);
  }
  const appliedEventIds = cleanHexList(input.appliedEventIds, 30, 'applied event ids');
  for (const id of appliedEventIds) tags.push(['q', id]);
  if (input.mergeCommit !== undefined) {
    if (!isValidCommit(input.mergeCommit)) throw new Error('Merge commit must be a commit id');
    tags.push(['merge-commit', input.mergeCommit.toLowerCase()]);
    tags.push(['r', input.mergeCommit.toLowerCase()]);
  }
  if (input.appliedCommits && input.appliedCommits.length > 0) {
    if (!Array.isArray(input.appliedCommits) || input.appliedCommits.length > 50) throw new Error('Too many applied commits');
    const commits = [];
    for (const commit of input.appliedCommits) {
      if (!isValidCommit(commit)) throw new Error('Applied commit must be a commit id');
      commits.push(commit.toLowerCase());
      tags.push(['r', commit.toLowerCase()]);
    }
    tags.splice(tags.length - commits.length, 0, ['applied-as-commits', ...commits]);
  }
  if (tags.length > GIT_MAX_TAGS) throw new Error('Too many status tags');
  return { kind: input.kind, content, tags, created_at: input.createdAt ?? Math.floor(Date.now() / 1000) };
}

export function parseStatus(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
  created_at?: number;
  pubkey?: string;
  id?: string;
}): ParsedStatus | null {
  if (!event || typeof event !== 'object') return null;
  if (typeof event.kind !== 'number' || !isStatusKind(event.kind) || !Array.isArray(event.tags)) return null;
  if (event.content !== undefined && (typeof event.content !== 'string' || event.content.length > 16 * 1024)) return null;
  const tags = sanitizeTags(event.tags);
  const eTags = tags.filter((t) => t[0] === 'e' && t[1] && HEX64.test(t[1]));
  const rootTag = eTags.find((t) => t[3] === 'root') || eTags.find((t) => t[3] !== 'reply');
  if (!rootTag) return null;
  const revisionTag = eTags.find((t) => t[3] === 'reply' && t[1] && t[1] !== rootTag[1]);
  const aTag = tags.find((t) => t[0] === 'a' && t[1]);
  const repo = aTag ? parseRepoAddress(aTag[1]) : null;
  const pTags = tags.filter((t) => t[0] === 'p' && t[1] && HEX64.test(t[1])).map((t) => t[1].toLowerCase());
  const qEventIds = tags.filter((t) => t[0] === 'q' && t[1] && HEX64.test(t[1])).map((t) => t[1].toLowerCase());
  const mergeCommitRaw = tags.find((t) => t[0] === 'merge-commit' && t[1] && isValidCommit(t[1]))?.[1].toLowerCase();
  const appliedCommits: string[] = [];
  for (const tag of tags) {
    if (tag[0] === 'applied-as-commits') {
      for (const value of tag.slice(1)) {
        if (isValidCommit(value) && !appliedCommits.includes(value.toLowerCase())) appliedCommits.push(value.toLowerCase());
      }
    }
  }
  const rTags = tags.filter((t) => t[0] === 'r' && t[1] && isValidCommit(t[1])).map((t) => t[1].toLowerCase());
  const repoEuc = rTags.find((r) => r !== mergeCommitRaw && !appliedCommits.includes(r));
  return {
    kind: event.kind,
    status: statusCode(event.kind),
    rootEventId: rootTag[1].toLowerCase(),
    ...(revisionTag ? { revisionEventId: revisionTag[1].toLowerCase() } : {}),
    ...(repo ? { repository: repo } : {}),
    pTags,
    content: typeof event.content === 'string' ? event.content : '',
    qEventIds,
    ...(mergeCommitRaw ? { mergeCommit: mergeCommitRaw } : {}),
    appliedCommits,
    ...(repoEuc ? { repoEuc } : {}),
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.pubkey && HEX64.test(event.pubkey) ? { pubkey: event.pubkey.toLowerCase() } : {}),
    ...(event.id && HEX64.test(event.id) ? { id: event.id.toLowerCase() } : {}),
  };
}

export interface StatusResolutionInput {
  root: { id: string; kind?: number; pubkey: string };
  repo?: { pubkey: string; maintainers?: readonly string[] } | null;
  revision?: { id: string } | null;
  events: ReadonlyArray<{
    kind?: number;
    pubkey?: string;
    created_at?: number;
    id?: string;
    content?: string;
    tags?: string[][];
  }>;
}

export interface ResolvedStatus {
  kind: StatusKind;
  code: 'open' | 'applied' | 'closed' | 'draft';
  source: 'default' | 'status' | 'revision';
  event?: ParsedStatus;
}

function defaultOpen(): ResolvedStatus {
  return { kind: STATUS_OPEN_KIND, code: 'open', source: 'default' };
}

/**
 * Resolve the status of a root issue/patch/PR.
 * Only statuses from the root author or a repo maintainer count; newest wins.
 * Patch revisions inherit the root status, except a revision not accepted in a
 * root 1631 (applied/merged) status becomes 1632 (closed).
 */
export function resolveStatus(input: StatusResolutionInput): ResolvedStatus {
  if (!input?.root || !HEX64.test(input.root.id) || !HEX64.test(input.root.pubkey)) return defaultOpen();
  const rootId = input.root.id.toLowerCase();
  const allowed = new Set<string>([input.root.pubkey.toLowerCase()]);
  if (input.repo) {
    if (HEX64.test(input.repo.pubkey)) allowed.add(input.repo.pubkey.toLowerCase());
    for (const maintainer of input.repo.maintainers || []) {
      if (HEX64.test(maintainer)) allowed.add(maintainer.toLowerCase());
    }
  }
  const candidates: ParsedStatus[] = [];
  for (const event of input.events) {
    const parsed = parseStatus(event);
    if (!parsed) continue;
    if (parsed.rootEventId !== rootId) continue;
    if (!parsed.pubkey || !allowed.has(parsed.pubkey)) continue;
    candidates.push(parsed);
  }
  candidates.sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    // NIP-01 tie-break for replaceable events: lowest event id wins.
    return (a.id || '\uffff').localeCompare(b.id || '\uffff');
  });
  const latest = candidates[0];
  if (!latest) return defaultOpen();

  if (input.revision && latest.kind === STATUS_APPLIED_KIND) {
    const revisionId = input.revision.id.toLowerCase();
    const accepted = latest.revisionEventId === revisionId
      || input.events.some((event) => {
        if (event.kind !== latest.kind || event.pubkey?.toLowerCase() !== latest.pubkey) return false;
        if (typeof event.created_at === 'number' && event.created_at !== latest.createdAt) return false;
        return Array.isArray(event.tags) && event.tags.some((t) =>
          Array.isArray(t) && t[0] === 'e' && t[3] === 'reply' && typeof t[1] === 'string' && t[1].toLowerCase() === revisionId);
      });
    if (!accepted) {
      return { kind: STATUS_CLOSED_KIND, code: 'closed', source: 'revision', event: latest };
    }
  }
  return {
    kind: latest.kind,
    code: statusCode(latest.kind),
    source: 'status',
    event: latest,
  };
}

// ── User grasp list (kind 10317) ─────────────────────────────────────

export interface GraspListInput {
  relays: string[];
  createdAt?: number;
}

export function buildGraspListTemplate(input: GraspListInput): Nip34Template {
  if (!input || !Array.isArray(input.relays)) throw new Error('Grasp list relays are required');
  const relays = cleanUrls(input.relays, 100, isValidRelayUrl, 'grasp relay URL');
  return {
    kind: GRASP_LIST_KIND,
    content: '',
    tags: relays.map((url) => ['g', url]),
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGraspList(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
}): string[] | null {
  if (!event || typeof event !== 'object') return null;
  if (event.kind !== GRASP_LIST_KIND || !Array.isArray(event.tags)) return null;
  const out: string[] = [];
  for (const tag of sanitizeTags(event.tags)) {
    if (tag[0] !== 'g' || typeof tag[1] !== 'string') continue;
    const url = tag[1].trim();
    if (!isValidRelayUrl(url)) continue;
    if (!out.some((u) => u.toLowerCase() === url.toLowerCase())) out.push(url);
    if (out.length >= 100) break;
  }
  return out;
}

// ── nostr:// clone URL helpers ───────────────────────────────────────

export interface NostrCloneUrlParts {
  /** npub1… or NIP-05 identifier (name@domain or domain). */
  authority: string;
  /** Optional relay hint (wss:// may be omitted). */
  relayHint?: string;
  /** Repository d tag value. */
  identifier: string;
}

export type ParsedNostrCloneUrl =
  | { type: 'naddr'; naddr: string }
  | { type: 'parts'; authority: string; relayHint?: string; identifier: string };

function validAuthority(value: string): boolean {
  if (!value || value.length > 200 || /\s/.test(value)) return false;
  if (value.toLowerCase().startsWith('npub1')) {
    try {
      return nip19.decode(value).type === 'npub';
    } catch {
      return false;
    }
  }
  if (value.includes('@')) {
    const [name, domain] = value.split('@');
    return !!name && !!domain && /^[A-Za-z0-9._+-]+$/.test(name) && /^[A-Za-z0-9.-]+$/.test(domain);
  }
  return /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value);
}

function validRelayHint(value: string): boolean {
  if (!value || value.length > 500 || /\s/.test(value) || hasControlChars(value)) return false;
  if (value.includes('://')) {
    try {
      const url = new URL(value);
      return url.protocol === 'wss:' || url.protocol === 'ws:';
    } catch {
      return false;
    }
  }
  return /^[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s]*)?$/.test(value);
}

export function buildNostrCloneUrl(parts: NostrCloneUrlParts): string {
  if (!parts || typeof parts !== 'object') throw new Error('Clone URL parts are required');
  const authority = parts.authority.trim();
  if (!validAuthority(authority)) throw new Error('Invalid nostr clone authority (npub or NIP-05)');
  const identifier = parts.identifier.trim();
  if (!identifier || identifier.length > 200 || hasControlChars(identifier)) {
    throw new Error('Invalid repository identifier');
  }
  const segments = [authority];
  if (parts.relayHint !== undefined && parts.relayHint.trim()) {
    const relayHint = parts.relayHint.trim();
    if (!validRelayHint(relayHint)) throw new Error('Invalid relay hint');
    if (!identifier) throw new Error('Relay hint requires an identifier');
    segments.push(encodeURIComponent(relayHint));
  }
  segments.push(encodeURIComponent(identifier));
  return `nostr://${segments.join('/')}`;
}

export function buildNostrNaddrCloneUrl(repo: { pubkey: string; d: string; relays?: string[] }): string {
  if (!HEX64.test(repo.pubkey)) throw new Error('Repo pubkey must be 64 hex characters');
  if (!isValidRepoDTag(repo.d)) throw new Error('Invalid repository identifier');
  const relays = (repo.relays || []).filter(isValidRelayUrl);
  const naddr = nip19.naddrEncode({
    kind: REPO_ANNOUNCEMENT_KIND,
    pubkey: repo.pubkey.toLowerCase(),
    identifier: repo.d,
    ...(relays.length > 0 ? { relays } : {}),
  });
  return `nostr://${naddr}`;
}

export function parseNostrCloneUrl(url: string): ParsedNostrCloneUrl | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed.toLowerCase().startsWith('nostr://')) return null;
  const rest = trimmed.slice('nostr://'.length);
  if (!rest || /\s/.test(rest)) return null;
  if (rest.startsWith('naddr1')) {
    try {
      const decoded = nip19.decode(rest);
      if (decoded.type !== 'naddr' || decoded.data.kind !== REPO_ANNOUNCEMENT_KIND) return null;
      return { type: 'naddr', naddr: rest };
    } catch {
      return null;
    }
  }
  const segments = rest.split('/');
  if (segments.length < 2 || segments.length > 3) return null;
  let authority: string;
  let identifier: string;
  let relayHint: string | undefined;
  try {
    authority = decodeURIComponent(segments[0]);
    if (segments.length === 2) {
      identifier = decodeURIComponent(segments[1]);
    } else {
      relayHint = decodeURIComponent(segments[1]);
      identifier = decodeURIComponent(segments[2]);
    }
  } catch {
    return null;
  }
  if (!validAuthority(authority)) return null;
  if (!identifier || identifier.length > 200 || hasControlChars(identifier)) return null;
  if (relayHint !== undefined && !validRelayHint(relayHint)) return null;
  return {
    type: 'parts',
    authority,
    ...(relayHint !== undefined ? { relayHint } : {}),
    identifier,
  };
}

export function isValidNostrCloneUrl(url: string): boolean {
  return parseNostrCloneUrl(url) !== null;
}
