// NIP-29 Relay-based Groups.
//
// Pure builders, strict parsers and small derivations for relay-scoped
// groups. Nothing here opens a socket or touches a generic Nostr cache; the
// pinned relay client lives in hooks/useRelayGroups.ts.

import { nip19, type Event } from 'nostr-tools';
import { normalizeWssRelayUrl } from './relayPolicy';

export const NIP29_GROUP_LIST_KIND = 10009;
export const NIP29_GROUP_METADATA_KIND = 39000;
export const NIP29_GROUP_ADMINS_KIND = 39001;
export const NIP29_GROUP_MEMBERS_KIND = 39002;
export const NIP29_GROUP_ROLES_KIND = 39003;
export const NIP29_GROUP_LIVEKIT_PARTICIPANTS_KIND = 39004;
export const NIP29_GROUP_PINS_KIND = 39005;
export const NIP29_CHAT_KIND = 9;
export const NIP29_JOIN_KIND = 9021;
export const NIP29_LEAVE_KIND = 9022;
export const NIP29_PUT_USER_KIND = 9000;
export const NIP29_REMOVE_USER_KIND = 9001;
export const NIP29_EDIT_METADATA_KIND = 9002;
export const NIP29_DELETE_EVENT_KIND = 9005;
export const NIP29_CREATE_GROUP_KIND = 9007;
export const NIP29_DELETE_GROUP_KIND = 9008;
export const NIP29_CREATE_INVITE_KIND = 9009;
export const NIP29_UPDATE_PIN_LIST_KIND = 9010;

export const NIP29_RELAY_AUTHORED_KINDS: ReadonlySet<number> = new Set([
  NIP29_GROUP_METADATA_KIND,
  NIP29_GROUP_ADMINS_KIND,
  NIP29_GROUP_MEMBERS_KIND,
  NIP29_GROUP_ROLES_KIND,
  NIP29_GROUP_LIVEKIT_PARTICIPANTS_KIND,
  NIP29_GROUP_PINS_KIND,
]);

export const NIP29_MODERATION_KINDS: ReadonlySet<number> = new Set([
  NIP29_PUT_USER_KIND,
  NIP29_REMOVE_USER_KIND,
  NIP29_EDIT_METADATA_KIND,
  NIP29_DELETE_EVENT_KIND,
  NIP29_CREATE_GROUP_KIND,
  NIP29_DELETE_GROUP_KIND,
  NIP29_CREATE_INVITE_KIND,
  NIP29_UPDATE_PIN_LIST_KIND,
]);

export const NIP29_CLIENT_WRITABLE_KINDS: ReadonlySet<number> = new Set([
  NIP29_GROUP_LIST_KIND,
  NIP29_CHAT_KIND,
  NIP29_JOIN_KIND,
  NIP29_LEAVE_KIND,
  ...NIP29_MODERATION_KINDS,
]);

export const MAX_NIP29_GROUP_ID_LENGTH = 128;
export const MAX_NIP29_PREVIOUS_REFS = 20;
export const MAX_NIP29_MESSAGE_CONTENT = 16384;
export const MAX_NIP29_MODERATION_CONTENT = 1000;
export const MAX_NIP29_TAGS = 256;
export const MAX_NIP29_TAG_ITEMS = 64;
export const MAX_NIP29_TAG_STRING = 8192;
export const MAX_NIP29_TOTAL_TAG_BYTES = 131072;
export const MAX_NIP29_EVENT_CONTENT = 65536;
export const MAX_NIP29_GROUP_LIST_ENTRIES = 200;
export const MAX_NIP29_PINS = 250;
export const MAX_NIP29_STORED_GROUPS = 200;
export const MAX_NIP29_PENDING_META_EVENTS = 100;
export const MAX_NIP29_PENDING_META_BYTES = 2 * 1024 * 1024;
export const MAX_NIP29_META_EVENTS_PER_CONNECTION = 2000;
export const MAX_NIP29_EVENTS_PER_CONNECTION = 3000;
export const MAX_NIP29_LIST_EVENTS = 200;
export const MAX_NIP29_GROUP_STREAM_GROUPS = 100;
export const MAX_NIP29_MIGRATION_AUTHORS = 150;
export const MAX_NIP29_CACHED_ADMIN_GROUPS = 100;
export const MAX_NIP29_CACHED_ADMINS_PER_GROUP = 100;
export const MAX_NIP29_CACHED_ADMIN_CACHE_BYTES = 65536;
export const NIP29_ADMIN_CACHE_STORAGE_KEY = 'bchnostr:nip29-admin-cache';
export const MAX_NIP29_OUTBOX_RELAYS = 8;
export const NIP29_DEFAULT_OUTBOX_RELAYS = ['wss://nos.lol/', 'wss://relay.primal.net/'];

export interface Nip29Template {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface Nip29SignedEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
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

function isPrintableAsciiNoSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

function isHex64(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}

function normalizeHex64(value: string): string {
  return value.toLowerCase();
}

function isHex128(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{128}$/i.test(value);
}

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 8640000000000;
}

const PROTOTYPE_RESERVED_GROUP_IDS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'toLocaleString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

export function isValidNip29GroupId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_NIP29_GROUP_ID_LENGTH
    && isPrintableAsciiNoSpace(value)
    && !PROTOTYPE_RESERVED_GROUP_IDS.has(value)
    && !Object.prototype.hasOwnProperty.call(Object.prototype, value);
}

export function isOwnRecordKey(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

export function getOwnRecordValue<T>(record: Record<string, T>, key: string): T | undefined {
  return isOwnRecordKey(record, key) ? record[key] : undefined;
}

export function setOwnRecordValue<T>(record: Record<string, T>, key: string, value: T): Record<string, T> {
  const next = { ...record };
  Object.defineProperty(next, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return next;
}

/** NIP-01 replaceable winner: higher created_at, then lowest id. */
export function isNewerNip01Replaceable(
  existingCreatedAt: number,
  existingId: string | undefined,
  incomingCreatedAt: number,
  incomingId: string | undefined,
): boolean {
  if (incomingCreatedAt !== existingCreatedAt) return incomingCreatedAt > existingCreatedAt;
  if (!incomingId) return false;
  if (!existingId) return true;
  return incomingId < existingId;
}

export function canProcessNip29Event(count: number, limit = MAX_NIP29_EVENTS_PER_CONNECTION): boolean {
  return Number.isFinite(count) && count >= 0 && count < limit;
}

function assertGroupId(value: unknown, label = 'Group id'): string {
  if (!isValidNip29GroupId(value)) throw new Error(`${label} must be 1-${MAX_NIP29_GROUP_ID_LENGTH} printable non-space characters`);
  return value;
}

export function sanitizeHttpUrl(value: unknown, maxLength = 2048): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength || hasControlChars(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(value, true)
    .trim()
    .slice(0, maxLength);
}

function cleanContent(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(value, true).slice(0, maxLength);
}

function assertCleanText(value: string | undefined, maxLength: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  const cleaned = value.trim();
  if (cleaned.length > maxLength) throw new Error(`${label} is too long (max ${maxLength})`);
  if (hasControlChars(cleaned, true)) throw new Error(`${label} contains control characters`);
  return cleaned;
}

function assertContent(value: string, maxLength: number, label = 'Content'): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  if (value.length > maxLength) throw new Error(`${label} is too long (max ${maxLength})`);
  if (hasControlChars(value, true)) throw new Error(`${label} contains control characters`);
  return value;
}

function assertHttpUrl(value: string, label: string): string {
  const sanitized = sanitizeHttpUrl(value);
  if (!sanitized) throw new Error(`${label} must be an http(s) URL without credentials`);
  return sanitized;
}

function assertInviteCode(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invite code must be a string');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256 || !isPrintableAsciiNoSpace(trimmed)) {
    throw new Error('Invite code must be 1-256 printable non-space characters');
  }
  return trimmed;
}

function assertPreviousRef(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}$/.test(value)) {
    throw new Error('Timeline reference must be 8 lowercase hex characters');
  }
  return value;
}

function assertPubkey(value: unknown, label = 'Pubkey'): string {
  if (!isHex64(value)) throw new Error(`${label} must be 64 hex characters`);
  return normalizeHex64(value);
}

function assertEventId(value: unknown, label = 'Event id'): string {
  if (!isHex64(value)) throw new Error(`${label} must be 64 hex characters`);
  return normalizeHex64(value);
}

export function validateNip29Tags(tags: unknown): tags is string[][] {
  if (!Array.isArray(tags) || tags.length > MAX_NIP29_TAGS) return false;
  let totalBytes = 0;
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length === 0 || tag.length > MAX_NIP29_TAG_ITEMS) return false;
    for (const item of tag) {
      if (typeof item !== 'string' || item.length > MAX_NIP29_TAG_STRING) return false;
      totalBytes += item.length;
      if (totalBytes > MAX_NIP29_TOTAL_TAG_BYTES) return false;
    }
  }
  return true;
}

function assertTemplateTags(tags: string[][]): void {
  if (!validateNip29Tags(tags)) {
    throw new Error(`Event tags exceed NIP-29 limits (max ${MAX_NIP29_TAGS} tags and bounded item sizes)`);
  }
}

/** Bounds check for a signed relay event before verifyEvent(). */
export function validateNip29SignedEvent(value: unknown): value is Nip29SignedEvent {
  if (!isRecord(value)) return false;
  if (!isHex64(value.id) || !isHex128(value.sig) || !isHex64(value.pubkey)) return false;
  if (!Number.isInteger(value.kind) || (value.kind as number) < 0 || (value.kind as number) > 65535) return false;
  if (!isFiniteTimestamp(value.created_at)) return false;
  if (typeof value.content !== 'string' || value.content.length > MAX_NIP29_EVENT_CONTENT) return false;
  return validateNip29Tags(value.tags);
}

interface EventCore {
  kind: number;
  tags: string[][];
  content: string;
  createdAt: number;
  id?: string;
  pubkey?: string;
}

function readEventCore(event: unknown, requireKind?: number): EventCore | null {
  if (!isRecord(event)) return null;
  if (!Number.isInteger(event.kind) || (event.kind as number) < 0 || (event.kind as number) > 65535) return null;
  if (requireKind !== undefined && event.kind !== requireKind) return null;
  if (!validateNip29Tags(event.tags)) return null;
  const content = typeof event.content === 'string' ? event.content : '';
  if (content.length > MAX_NIP29_EVENT_CONTENT) return null;
  if (!isFiniteTimestamp(event.created_at)) return null;
  const core: EventCore = {
    kind: event.kind as number,
    tags: event.tags,
    content,
    createdAt: event.created_at,
  };
  if (event.id !== undefined) {
    if (!isHex64(event.id)) return null;
    core.id = normalizeHex64(event.id);
  }
  if (event.pubkey !== undefined) {
    if (!isHex64(event.pubkey)) return null;
    core.pubkey = normalizeHex64(event.pubkey);
  }
  return core;
}

function tagsNamed(tags: readonly string[][], name: string): string[][] {
  return tags.filter((tag) => tag[0] === name);
}

function firstTagValue(tags: readonly string[][], name: string): string | undefined {
  return tags.find((tag) => tag[0] === name)?.[1];
}

function hasTag(tags: readonly string[][], name: string): boolean {
  return tags.some((tag) => tag[0] === name);
}

function parseSupportedKinds(tags: readonly string[][]): number[] | null | undefined {
  const tagsWithKinds = tagsNamed(tags, 'supported_kinds');
  if (tagsWithKinds.length === 0) return null;
  const kinds: number[] = [];
  for (const tag of tagsWithKinds) {
    for (const raw of tag.slice(1)) {
      if (!/^\d+$/.test(raw)) return undefined;
      const kind = Number(raw);
      if (!Number.isInteger(kind) || kind < 0 || kind > 65535) return undefined;
      if (!kinds.includes(kind)) kinds.push(kind);
    }
  }
  return kinds;
}

function parseDGroupId(tags: readonly string[][]): string | null {
  const dTags = tagsNamed(tags, 'd');
  if (dTags.length !== 1) return null;
  const value = dTags[0][1];
  return isValidNip29GroupId(value) ? value : null;
}

function parseHGroupId(tags: readonly string[][]): string | null {
  const hTags = tagsNamed(tags, 'h');
  if (hTags.length !== 1) return null;
  const value = hTags[0][1];
  return isValidNip29GroupId(value) ? value : null;
}

export interface GroupMetadata {
  kind: typeof NIP29_GROUP_METADATA_KIND;
  groupId: string;
  name: string;
  picture?: string;
  banner?: string;
  about?: string;
  private: boolean;
  restricted: boolean;
  hidden: boolean;
  closed: boolean;
  livekit: boolean;
  /** null means the tag is absent and all kinds are assumed supported. */
  supportedKinds: number[] | null;
  parent?: string;
  children: string[];
  createdAt: number;
  id?: string;
  pubkey?: string;
}

export interface GroupMetadataInput {
  groupId: string;
  name?: string;
  picture?: string;
  banner?: string;
  about?: string;
  private?: boolean;
  restricted?: boolean;
  hidden?: boolean;
  closed?: boolean;
  livekit?: boolean;
  supportedKinds?: number[] | null;
  parent?: string | null;
  children?: string[];
  createdAt?: number;
}

function buildMetadataTagFields(input: GroupMetadataInput): string[][] {
  const groupId = assertGroupId(input.groupId);
  const tags: string[][] = [];
  const name = assertCleanText(input.name, 200, 'Group name');
  if (name) tags.push(['name', name]);
  if (input.picture !== undefined && input.picture !== '') {
    tags.push(['picture', assertHttpUrl(input.picture, 'Group picture')]);
  }
  if (input.banner !== undefined && input.banner !== '') {
    tags.push(['banner', assertHttpUrl(input.banner, 'Group banner')]);
  }
  const about = assertCleanText(input.about, 2000, 'Group about');
  if (about) tags.push(['about', about]);
  if (input.private) tags.push(['private']);
  if (input.restricted) tags.push(['restricted']);
  if (input.hidden) tags.push(['hidden']);
  if (input.closed) tags.push(['closed']);
  if (input.livekit) tags.push(['livekit']);
  if (input.supportedKinds !== undefined && input.supportedKinds !== null) {
    if (!Array.isArray(input.supportedKinds)) throw new Error('supportedKinds must be an array');
    if (input.supportedKinds.length > 256) throw new Error('Too many supported kinds');
    const clean = [...new Set(input.supportedKinds)];
    for (const kind of clean) {
      if (!Number.isInteger(kind) || kind < 0 || kind > 65535) throw new Error('Supported kind must be an integer 0-65535');
    }
    tags.push(['supported_kinds', ...clean.map(String)]);
  }
  if (input.parent !== undefined && input.parent !== null) {
    const parent = assertGroupId(input.parent, 'Parent group id');
    if (parent === groupId) throw new Error('A group cannot be its own parent');
    tags.push(['parent', parent]);
  }
  if (input.children !== undefined) {
    if (!Array.isArray(input.children)) throw new Error('children must be an array');
    if (input.children.length > 256) throw new Error('Too many child groups');
    const seen = new Set<string>();
    for (const child of input.children) {
      const id = assertGroupId(child, 'Child group id');
      if (id === groupId) throw new Error('A group cannot be its own child');
      if (seen.has(id)) continue;
      seen.add(id);
      tags.push(['child', id]);
    }
  }
  return tags;
}

export function buildGroupMetadataTemplate(input: GroupMetadataInput): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const tags = [['d', groupId], ...buildMetadataTagFields(input)];
  assertTemplateTags(tags);
  return {
    kind: NIP29_GROUP_METADATA_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGroupMetadata(event: unknown): GroupMetadata | null {
  const core = readEventCore(event, NIP29_GROUP_METADATA_KIND);
  if (!core) return null;
  const tags = core.tags;
  const groupId = parseDGroupId(tags);
  if (!groupId) return null;
  const supportedKinds = parseSupportedKinds(tags);
  if (supportedKinds === undefined) return null;

  const parentTags = tagsNamed(tags, 'parent');
  if (parentTags.length > 1) return null;
  let parent: string | undefined;
  if (parentTags.length === 1) {
    const value = parentTags[0][1];
    if (!isValidNip29GroupId(value) || value === groupId) return null;
    parent = value;
  }

  const children: string[] = [];
  for (const tag of tagsNamed(tags, 'child')) {
    if (tag.length < 2) return null;
    for (const raw of tag.slice(1)) {
      if (!isValidNip29GroupId(raw) || raw === groupId) return null;
      if (!children.includes(raw)) children.push(raw);
    }
  }

  const name = cleanText(firstTagValue(tags, 'name'), 200) || groupId;
  const about = cleanText(firstTagValue(tags, 'about'), 2000);
  const picture = sanitizeHttpUrl(firstTagValue(tags, 'picture'));
  const banner = sanitizeHttpUrl(firstTagValue(tags, 'banner'));

  const metadata: GroupMetadata = {
    kind: NIP29_GROUP_METADATA_KIND,
    groupId,
    name,
    private: hasTag(tags, 'private'),
    restricted: hasTag(tags, 'restricted'),
    hidden: hasTag(tags, 'hidden'),
    closed: hasTag(tags, 'closed'),
    livekit: hasTag(tags, 'livekit'),
    supportedKinds,
    children,
    createdAt: core.createdAt,
  };
  if (picture) metadata.picture = picture;
  if (banner) metadata.banner = banner;
  if (about) metadata.about = about;
  if (parent) metadata.parent = parent;
  if (core.id) metadata.id = core.id;
  if (core.pubkey) metadata.pubkey = core.pubkey;
  return metadata;
}

export interface GroupAdmin {
  pubkey: string;
  roles: string[];
}

export interface GroupAdmins {
  kind: typeof NIP29_GROUP_ADMINS_KIND;
  groupId: string;
  admins: GroupAdmin[];
  content: string;
  createdAt: number;
  id?: string;
  pubkey?: string;
}

export function buildGroupAdminsTemplate(input: {
  groupId: string;
  admins: GroupAdmin[];
  content?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const tags: string[][] = [['d', groupId]];
  let count = 0;
  for (const admin of input.admins) {
    const pubkey = assertPubkey(admin.pubkey);
    if (admin.roles.length > 32) throw new Error('Too many roles on an admin');
    const roles = admin.roles.map((role) => {
      const cleaned = assertCleanText(role, 64, 'Role');
      if (!cleaned) throw new Error('Role cannot be empty');
      return cleaned;
    });
    tags.push(['p', pubkey, ...roles]);
    count += 1;
    if (count > MAX_NIP29_TAGS - 2) throw new Error('Too many admins');
  }
  assertTemplateTags(tags);
  return {
    kind: NIP29_GROUP_ADMINS_KIND,
    content: assertContent(input.content ?? '', 2000, 'Admins content'),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGroupAdmins(event: unknown): GroupAdmins | null {
  const core = readEventCore(event, NIP29_GROUP_ADMINS_KIND);
  if (!core) return null;
  const groupId = parseDGroupId(core.tags);
  if (!groupId) return null;
  const byPubkey = new Map<string, GroupAdmin>();
  for (const tag of tagsNamed(core.tags, 'p')) {
    if (!isHex64(tag[1])) return null;
    const pubkey = normalizeHex64(tag[1]);
    const roles = tag.slice(2).map((role) => cleanText(role, 64)).filter(Boolean);
    if (roles.length > 32) return null;
    const existing = byPubkey.get(pubkey);
    if (existing) {
      for (const role of roles) {
        if (!existing.roles.includes(role)) existing.roles.push(role);
      }
    } else {
      byPubkey.set(pubkey, { pubkey, roles: [...new Set(roles)] });
    }
  }
  const result: GroupAdmins = {
    kind: NIP29_GROUP_ADMINS_KIND,
    groupId,
    admins: [...byPubkey.values()],
    content: cleanContent(core.content, 2000),
    createdAt: core.createdAt,
  };
  if (core.id) result.id = core.id;
  if (core.pubkey) result.pubkey = core.pubkey;
  return result;
}

export interface GroupMembers {
  kind: typeof NIP29_GROUP_MEMBERS_KIND;
  groupId: string;
  members: string[];
  content: string;
  createdAt: number;
  id?: string;
  pubkey?: string;
}

export function buildGroupMembersTemplate(input: {
  groupId: string;
  members: string[];
  content?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  if (input.members.length > MAX_NIP29_TAGS - 2) throw new Error('Too many members');
  const seen = new Set<string>();
  const tags: string[][] = [['d', groupId]];
  for (const member of input.members) {
    const pubkey = assertPubkey(member);
    if (seen.has(pubkey)) continue;
    seen.add(pubkey);
    tags.push(['p', pubkey]);
  }
  assertTemplateTags(tags);
  return {
    kind: NIP29_GROUP_MEMBERS_KIND,
    content: assertContent(input.content ?? '', 2000, 'Members content'),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGroupMembers(event: unknown): GroupMembers | null {
  const core = readEventCore(event, NIP29_GROUP_MEMBERS_KIND);
  if (!core) return null;
  const groupId = parseDGroupId(core.tags);
  if (!groupId) return null;
  const members: string[] = [];
  for (const tag of tagsNamed(core.tags, 'p')) {
    if (!isHex64(tag[1])) return null;
    const pubkey = normalizeHex64(tag[1]);
    if (!members.includes(pubkey)) members.push(pubkey);
  }
  const result: GroupMembers = {
    kind: NIP29_GROUP_MEMBERS_KIND,
    groupId,
    members,
    content: cleanContent(core.content, 2000),
    createdAt: core.createdAt,
  };
  if (core.id) result.id = core.id;
  if (core.pubkey) result.pubkey = core.pubkey;
  return result;
}

export interface GroupRole {
  name: string;
  description?: string;
}

export interface GroupRoles {
  kind: typeof NIP29_GROUP_ROLES_KIND;
  groupId: string;
  roles: GroupRole[];
  content: string;
  createdAt: number;
  id?: string;
  pubkey?: string;
}

export function buildGroupRolesTemplate(input: {
  groupId: string;
  roles: GroupRole[];
  content?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  if (input.roles.length > 128) throw new Error('Too many roles');
  const tags: string[][] = [['d', groupId]];
  for (const role of input.roles) {
    const name = assertCleanText(role.name, 64, 'Role name');
    if (!name) throw new Error('Role name is required');
    const description = assertCleanText(role.description, 256, 'Role description');
    if (description) tags.push(['role', name, description]);
    else tags.push(['role', name]);
  }
  assertTemplateTags(tags);
  return {
    kind: NIP29_GROUP_ROLES_KIND,
    content: assertContent(input.content ?? '', 2000, 'Roles content'),
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGroupRoles(event: unknown): GroupRoles | null {
  const core = readEventCore(event, NIP29_GROUP_ROLES_KIND);
  if (!core) return null;
  const groupId = parseDGroupId(core.tags);
  if (!groupId) return null;
  const roles: GroupRole[] = [];
  for (const tag of tagsNamed(core.tags, 'role')) {
    const name = cleanText(tag[1], 64);
    if (!name) return null;
    if (roles.some((role) => role.name === name)) continue;
    const description = cleanText(tag[2], 256);
    roles.push(description ? { name, description } : { name });
    if (roles.length > 128) return null;
  }
  const result: GroupRoles = {
    kind: NIP29_GROUP_ROLES_KIND,
    groupId,
    roles,
    content: cleanContent(core.content, 2000),
    createdAt: core.createdAt,
  };
  if (core.id) result.id = core.id;
  if (core.pubkey) result.pubkey = core.pubkey;
  return result;
}

export interface GroupLivekitParticipants {
  kind: typeof NIP29_GROUP_LIVEKIT_PARTICIPANTS_KIND;
  groupId: string;
  participants: string[];
  createdAt: number;
  id?: string;
  pubkey?: string;
}

export function parseGroupLivekitParticipants(event: unknown): GroupLivekitParticipants | null {
  const core = readEventCore(event, NIP29_GROUP_LIVEKIT_PARTICIPANTS_KIND);
  if (!core) return null;
  const groupId = parseDGroupId(core.tags);
  if (!groupId) return null;
  const participants: string[] = [];
  for (const tag of tagsNamed(core.tags, 'participant')) {
    if (!isHex64(tag[1])) return null;
    const pubkey = normalizeHex64(tag[1]);
    if (!participants.includes(pubkey)) participants.push(pubkey);
  }
  const result: GroupLivekitParticipants = {
    kind: NIP29_GROUP_LIVEKIT_PARTICIPANTS_KIND,
    groupId,
    participants,
    createdAt: core.createdAt,
  };
  if (core.id) result.id = core.id;
  if (core.pubkey) result.pubkey = core.pubkey;
  return result;
}

export type PinRef = { type: 'e'; value: string } | { type: 'a'; value: string };

export interface GroupPins {
  kind: typeof NIP29_GROUP_PINS_KIND;
  groupId: string;
  refs: PinRef[];
  createdAt: number;
  id?: string;
  pubkey?: string;
}

function isValidPinAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512) return false;
  const match = value.match(/^(\d+):([0-9a-f]{64}):(.+)$/);
  if (!match) return false;
  const kind = Number(match[1]);
  if (!Number.isInteger(kind) || kind < 30000 || kind > 39999) return false;
  return !/\s/.test(match[3]) && !hasControlChars(match[3]);
}

function normalizePinRefs(refs: readonly PinRef[], label = 'Pin'): string[][] {
  if (!Array.isArray(refs)) throw new Error(`${label} references must be an array`);
  if (refs.length > MAX_NIP29_PINS) throw new Error(`Too many ${label.toLowerCase()} references`);
  return refs.map((ref) => {
    if (ref.type === 'e') return ['e', assertEventId(ref.value)];
    if (ref.type === 'a') {
      if (!isValidPinAddress(ref.value)) throw new Error(`${label} address must be kind:pubkey:d for kind 30000-39999`);
      return ['a', ref.value];
    }
    throw new Error(`Unsupported ${label.toLowerCase()} reference type`);
  });
}

export function buildGroupPinsTemplate(input: {
  groupId: string;
  refs: PinRef[];
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const tags = [['d', groupId], ...normalizePinRefs(input.refs)];
  assertTemplateTags(tags);
  return {
    kind: NIP29_GROUP_PINS_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGroupPins(event: unknown): GroupPins | null {
  const core = readEventCore(event, NIP29_GROUP_PINS_KIND);
  if (!core) return null;
  const groupId = parseDGroupId(core.tags);
  if (!groupId) return null;
  const refs: PinRef[] = [];
  for (const tag of core.tags) {
    if (tag[0] === 'e') {
      if (!isHex64(tag[1])) return null;
      refs.push({ type: 'e', value: normalizeHex64(tag[1]) });
    } else if (tag[0] === 'a') {
      if (!isValidPinAddress(tag[1])) return null;
      refs.push({ type: 'a', value: tag[1] });
    }
    if (refs.length > MAX_NIP29_PINS) return null;
  }
  const result: GroupPins = {
    kind: NIP29_GROUP_PINS_KIND,
    groupId,
    refs,
    createdAt: core.createdAt,
  };
  if (core.id) result.id = core.id;
  if (core.pubkey) result.pubkey = core.pubkey;
  return result;
}

export interface GroupMessage {
  kind: typeof NIP29_CHAT_KIND;
  groupId: string;
  content: string;
  previousRefs: string[];
  createdAt: number;
  id?: string;
  pubkey?: string;
}

export function buildGroupMessageTemplate(input: {
  groupId: string;
  content: string;
  previousRefs?: string[];
  createdAt?: number;
  kind?: typeof NIP29_CHAT_KIND;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const content = assertContent(input.content, MAX_NIP29_MESSAGE_CONTENT, 'Message');
  if (!content.trim()) throw new Error('Message cannot be empty');
  if (input.kind !== undefined && input.kind !== NIP29_CHAT_KIND) {
    throw new Error('Group chat messages must use kind 9');
  }
  const refs = input.previousRefs ?? [];
  if (!Array.isArray(refs)) throw new Error('previousRefs must be an array');
  if (refs.length > MAX_NIP29_PREVIOUS_REFS) throw new Error('Too many timeline references');
  const uniqueRefs = [...new Set(refs.map(assertPreviousRef))];
  const tags: string[][] = [['h', groupId]];
  if (uniqueRefs.length > 0) tags.push(['previous', ...uniqueRefs]);
  assertTemplateTags(tags);
  return {
    kind: NIP29_CHAT_KIND,
    content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGroupMessage(event: unknown, expectedGroupId?: string): GroupMessage | null {
  const core = readEventCore(event, NIP29_CHAT_KIND);
  if (!core) return null;
  const groupId = parseHGroupId(core.tags);
  if (!groupId) return null;
  if (expectedGroupId !== undefined && groupId !== expectedGroupId) return null;
  if (core.content.length > MAX_NIP29_MESSAGE_CONTENT) return null;
  const previousRefs: string[] = [];
  for (const tag of tagsNamed(core.tags, 'previous')) {
    for (const raw of tag.slice(1)) {
      if (typeof raw !== 'string' || !/^[0-9a-f]{8}$/.test(raw)) return null;
      if (!previousRefs.includes(raw)) previousRefs.push(raw);
      if (previousRefs.length > MAX_NIP29_PREVIOUS_REFS) return null;
    }
  }
  const message: GroupMessage = {
    kind: NIP29_CHAT_KIND,
    groupId,
    content: cleanContent(core.content, MAX_NIP29_MESSAGE_CONTENT),
    previousRefs,
    createdAt: core.createdAt,
  };
  if (core.id) message.id = core.id;
  if (core.pubkey) message.pubkey = core.pubkey;
  return message;
}

/** Pick first 8 chars of up to `max` recent relay-seen events, excluding self. */
export function selectPreviousRefs(
  events: ReadonlyArray<{ id?: unknown; pubkey?: unknown }>,
  selfPubkey?: string | null,
  max = 6,
): string[] {
  const limit = Math.max(0, Math.min(MAX_NIP29_PREVIOUS_REFS, Math.floor(max)));
  if (limit === 0) return [];
  const self = selfPubkey?.toLowerCase();
  const refs: string[] = [];
  const recent = events.slice(-50).reverse();
  for (const event of recent) {
    if (typeof event.id !== 'string' || !/^[0-9a-f]{64}$/i.test(event.id)) continue;
    if (self && typeof event.pubkey === 'string' && event.pubkey.toLowerCase() === self) continue;
    const ref = event.id.slice(0, 8).toLowerCase();
    if (!refs.includes(ref)) refs.push(ref);
    if (refs.length >= limit) break;
  }
  return refs;
}

function baseTemplate(kind: number, groupId: string, content: string, tags: string[][], createdAt?: number): Nip29Template {
  const allTags = [['h', groupId], ...tags];
  assertTemplateTags(allTags);
  return {
    kind,
    content,
    tags: allTags,
    created_at: createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function buildJoinRequestTemplate(input: {
  groupId: string;
  code?: string;
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const tags: string[][] = [];
  if (input.code !== undefined && input.code !== '') tags.push(['code', assertInviteCode(input.code)]);
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Join reason') ?? '';
  return baseTemplate(NIP29_JOIN_KIND, groupId, reason, tags, input.createdAt);
}

export function buildLeaveRequestTemplate(input: {
  groupId: string;
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Leave reason') ?? '';
  return baseTemplate(NIP29_LEAVE_KIND, groupId, reason, [], input.createdAt);
}

export function buildPutUserTemplate(input: {
  groupId: string;
  pubkey: string;
  roles?: string[];
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const pubkey = assertPubkey(input.pubkey);
  const roles = input.roles ?? [];
  if (roles.length > 32) throw new Error('Too many roles');
  const cleanRoles = roles.map((role) => {
    const cleaned = assertCleanText(role, 64, 'Role');
    if (!cleaned) throw new Error('Role cannot be empty');
    return cleaned;
  });
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Reason') ?? '';
  return baseTemplate(NIP29_PUT_USER_KIND, groupId, reason, [['p', pubkey, ...cleanRoles]], input.createdAt);
}

export function buildRemoveUserTemplate(input: {
  groupId: string;
  pubkey: string;
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const pubkey = assertPubkey(input.pubkey);
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Reason') ?? '';
  return baseTemplate(NIP29_REMOVE_USER_KIND, groupId, reason, [['p', pubkey]], input.createdAt);
}

export function buildEditMetadataTemplate(input: GroupMetadataInput): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const tags = buildMetadataTagFields(input);
  return baseTemplate(NIP29_EDIT_METADATA_KIND, groupId, '', tags, input.createdAt);
}

export function buildDeleteEventTemplate(input: {
  groupId: string;
  eventId: string;
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const eventId = assertEventId(input.eventId);
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Reason') ?? '';
  return baseTemplate(NIP29_DELETE_EVENT_KIND, groupId, reason, [['e', eventId]], input.createdAt);
}

export function buildCreateGroupTemplate(input: {
  groupId: string;
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Reason') ?? '';
  return baseTemplate(NIP29_CREATE_GROUP_KIND, groupId, reason, [], input.createdAt);
}

export function buildDeleteGroupTemplate(input: {
  groupId: string;
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Reason') ?? '';
  return baseTemplate(NIP29_DELETE_GROUP_KIND, groupId, reason, [], input.createdAt);
}

export function buildCreateInviteTemplate(input: {
  groupId: string;
  code: string;
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const code = assertInviteCode(input.code);
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Reason') ?? '';
  return baseTemplate(NIP29_CREATE_INVITE_KIND, groupId, reason, [['code', code]], input.createdAt);
}

export function buildUpdatePinListTemplate(input: {
  groupId: string;
  refs: PinRef[];
  reason?: string;
  createdAt?: number;
}): Nip29Template {
  const groupId = assertGroupId(input.groupId);
  const reason = assertCleanText(input.reason, MAX_NIP29_MODERATION_CONTENT, 'Reason') ?? '';
  return baseTemplate(NIP29_UPDATE_PIN_LIST_KIND, groupId, reason, normalizePinRefs(input.refs), input.createdAt);
}

export type GroupModerationAction =
  | { kind: typeof NIP29_PUT_USER_KIND; groupId: string; content: string; createdAt: number; pubkey: string; roles: string[] }
  | { kind: typeof NIP29_REMOVE_USER_KIND; groupId: string; content: string; createdAt: number; pubkey: string }
  | { kind: typeof NIP29_EDIT_METADATA_KIND; groupId: string; content: string; createdAt: number; metadata: Partial<GroupMetadataInput> }
  | { kind: typeof NIP29_DELETE_EVENT_KIND; groupId: string; content: string; createdAt: number; eventId: string }
  | { kind: typeof NIP29_CREATE_GROUP_KIND | typeof NIP29_DELETE_GROUP_KIND; groupId: string; content: string; createdAt: number }
  | { kind: typeof NIP29_CREATE_INVITE_KIND; groupId: string; content: string; createdAt: number; code: string }
  | { kind: typeof NIP29_UPDATE_PIN_LIST_KIND; groupId: string; content: string; createdAt: number; refs: PinRef[] };

export function parseGroupModerationEvent(event: unknown, expectedGroupId?: string): GroupModerationAction | null {
  if (!isRecord(event) || !Number.isInteger(event.kind)) return null;
  const kind = event.kind as number;
  if (!NIP29_MODERATION_KINDS.has(kind)) return null;
  const core = readEventCore(event);
  if (!core) return null;
  const groupId = parseHGroupId(core.tags);
  if (!groupId) return null;
  if (expectedGroupId !== undefined && groupId !== expectedGroupId) return null;
  const content = cleanContent(core.content, MAX_NIP29_MODERATION_CONTENT);
  const createdAt = core.createdAt;

  if (kind === NIP29_PUT_USER_KIND) {
    const p = firstTagValue(core.tags, 'p');
    if (!isHex64(p)) return null;
    const pTag = tagsNamed(core.tags, 'p')[0];
    const roles = pTag.slice(2).map((r) => cleanText(r, 64)).filter(Boolean);
    return { kind: NIP29_PUT_USER_KIND, groupId, content, createdAt, pubkey: normalizeHex64(p), roles };
  }
  if (kind === NIP29_REMOVE_USER_KIND) {
    const p = firstTagValue(core.tags, 'p');
    if (!isHex64(p)) return null;
    return { kind: NIP29_REMOVE_USER_KIND, groupId, content, createdAt, pubkey: normalizeHex64(p) };
  }
  if (kind === NIP29_DELETE_EVENT_KIND) {
    const e = firstTagValue(core.tags, 'e');
    if (!isHex64(e)) return null;
    return { kind: NIP29_DELETE_EVENT_KIND, groupId, content, createdAt, eventId: normalizeHex64(e) };
  }
  if (kind === NIP29_CREATE_INVITE_KIND) {
    const code = firstTagValue(core.tags, 'code');
    if (typeof code !== 'string' || !code) return null;
    try {
      return { kind: NIP29_CREATE_INVITE_KIND, groupId, content, createdAt, code: assertInviteCode(code) };
    } catch {
      return null;
    }
  }
  if (kind === NIP29_UPDATE_PIN_LIST_KIND) {
    const refs: PinRef[] = [];
    for (const tag of core.tags) {
      if (tag[0] === 'e') {
        if (!isHex64(tag[1])) return null;
        refs.push({ type: 'e', value: normalizeHex64(tag[1]) });
      } else if (tag[0] === 'a') {
        if (!isValidPinAddress(tag[1])) return null;
        refs.push({ type: 'a', value: tag[1] });
      }
      if (refs.length > MAX_NIP29_PINS) return null;
    }
    return { kind: NIP29_UPDATE_PIN_LIST_KIND, groupId, content, createdAt, refs };
  }
  if (kind === NIP29_EDIT_METADATA_KIND) {
    const metadata: Partial<GroupMetadataInput> = { groupId };
    const name = firstTagValue(core.tags, 'name');
    const about = firstTagValue(core.tags, 'about');
    const picture = firstTagValue(core.tags, 'picture');
    const banner = firstTagValue(core.tags, 'banner');
    const parentTags = tagsNamed(core.tags, 'parent');
    if (parentTags.length > 1) return null;
    if (name !== undefined) metadata.name = cleanText(name, 200);
    if (about !== undefined) metadata.about = cleanText(about, 2000);
    if (picture !== undefined) {
      const clean = sanitizeHttpUrl(picture);
      if (!clean) return null;
      metadata.picture = clean;
    }
    if (banner !== undefined) {
      const clean = sanitizeHttpUrl(banner);
      if (!clean) return null;
      metadata.banner = clean;
    }
    if (parentTags.length === 1) {
      if (!isValidNip29GroupId(parentTags[0][1]) || parentTags[0][1] === groupId) return null;
      metadata.parent = parentTags[0][1];
    } else {
      metadata.parent = null;
    }
    metadata.private = hasTag(core.tags, 'private');
    metadata.restricted = hasTag(core.tags, 'restricted');
    metadata.hidden = hasTag(core.tags, 'hidden');
    metadata.closed = hasTag(core.tags, 'closed');
    metadata.livekit = hasTag(core.tags, 'livekit');
    const supported = parseSupportedKinds(core.tags);
    if (supported === undefined) return null;
    metadata.supportedKinds = supported;
    const children: string[] = [];
    for (const tag of tagsNamed(core.tags, 'child')) {
      if (tag.length < 2) return null;
      for (const raw of tag.slice(1)) {
        if (!isValidNip29GroupId(raw) || raw === groupId) return null;
        if (!children.includes(raw)) children.push(raw);
      }
    }
    metadata.children = children;
    return { kind: NIP29_EDIT_METADATA_KIND, groupId, content, createdAt, metadata };
  }
  return { kind: kind as typeof NIP29_CREATE_GROUP_KIND | typeof NIP29_DELETE_GROUP_KIND, groupId, content, createdAt };
}

export interface MembershipState {
  pubkey: string;
  isMember: boolean;
  roles: string[];
  latestKind: typeof NIP29_PUT_USER_KIND | typeof NIP29_REMOVE_USER_KIND | null;
  latestEventId: string | null;
  latestCreatedAt: number | null;
}

/**
 * Reconstruct membership from the newest kind:9000 or kind:9001 per pubkey.
 * Absence of both means not a member. Subgroup membership is never inherited.
 */
export function deriveGroupMembership(
  events: readonly unknown[],
  groupId?: string,
  onlyPubkey?: string,
): Map<string, MembershipState> {
  const states = new Map<string, MembershipState & { orderKey: string }>();
  const wanted = onlyPubkey ? normalizeHex64(onlyPubkey) : undefined;
  for (const raw of events) {
    if (!isRecord(raw) || (raw.kind !== NIP29_PUT_USER_KIND && raw.kind !== NIP29_REMOVE_USER_KIND)) continue;
    const core = readEventCore(raw);
    if (!core) continue;
    const eventGroup = parseHGroupId(core.tags);
    if (!eventGroup) continue;
    if (groupId !== undefined && eventGroup !== groupId) continue;
    for (const tag of tagsNamed(core.tags, 'p')) {
      if (!isHex64(tag[1])) continue;
      const pubkey = normalizeHex64(tag[1]);
      if (wanted && pubkey !== wanted) continue;
      const eventId = core.id ?? '';
      const orderKey = `${String(core.createdAt).padStart(16, '0')}:${eventId}`;
      const existing = states.get(pubkey);
      if (existing && existing.orderKey > orderKey) continue;
      const roles = core.kind === NIP29_PUT_USER_KIND
        ? tag.slice(2).map((r) => cleanText(r, 64)).filter(Boolean)
        : [];
      states.set(pubkey, {
        pubkey,
        isMember: core.kind === NIP29_PUT_USER_KIND,
        roles: [...new Set(roles)],
        latestKind: core.kind === NIP29_PUT_USER_KIND ? NIP29_PUT_USER_KIND : NIP29_REMOVE_USER_KIND,
        latestEventId: core.id ?? null,
        latestCreatedAt: core.createdAt,
        orderKey,
      });
    }
  }
  const result = new Map<string, MembershipState>();
  for (const [pubkey, state] of states) {
    const { orderKey: _orderKey, ...clean } = state;
    result.set(pubkey, clean);
  }
  return result;
}

export function getMembershipState(
  events: readonly unknown[],
  pubkey: string,
  groupId?: string,
): MembershipState {
  if (!isHex64(pubkey)) {
    return {
      pubkey: '',
      isMember: false,
      roles: [],
      latestKind: null,
      latestEventId: null,
      latestCreatedAt: null,
    };
  }
  const normalized = normalizeHex64(pubkey);
  const map = deriveGroupMembership(events, groupId, normalized);
  return map.get(normalized) ?? {
    pubkey: normalized,
    isMember: false,
    roles: [],
    latestKind: null,
    latestEventId: null,
    latestCreatedAt: null,
  };
}

export function isGroupAdmin(admins: GroupAdmins | null | undefined, pubkey: string | null | undefined): boolean {
  if (!admins || !isHex64(pubkey)) return false;
  const normalized = normalizeHex64(pubkey);
  return admins.admins.some((admin) => admin.pubkey === normalized);
}

export interface GroupListEntry {
  groupId: string;
  relayUrl: string;
  name?: string;
}

export interface GroupList {
  kind: typeof NIP29_GROUP_LIST_KIND;
  entries: GroupListEntry[];
  relays: string[];
  createdAt: number;
  id?: string;
  pubkey?: string;
}

export function buildGroupListTemplate(input: {
  entries: GroupListEntry[];
  relays?: string[];
  createdAt?: number;
}): Nip29Template {
  if (!Array.isArray(input.entries)) throw new Error('Group list entries must be an array');
  if (input.entries.length > MAX_NIP29_GROUP_LIST_ENTRIES) throw new Error('Too many groups in list');
  const tags: string[][] = [];
  const relays = new Set<string>();
  const seen = new Set<string>();
  for (const entry of input.entries) {
    const groupId = assertGroupId(entry.groupId);
    const relayUrl = normalizeWssRelayUrl(entry.relayUrl);
    if (!relayUrl) throw new Error('Group list relay must be an allowed wss:// relay');
    const name = assertCleanText(entry.name, 200, 'Group name');
    const key = `${groupId}\n${relayUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    relays.add(relayUrl);
    const tag = ['group', groupId, relayUrl];
    if (name) tag.push(name);
    tags.push(tag);
  }
  for (const relay of input.relays ?? []) {
    const relayUrl = normalizeWssRelayUrl(relay);
    if (!relayUrl) throw new Error('Group list relay must be an allowed wss:// relay');
    relays.add(relayUrl);
  }
  for (const relay of relays) tags.push(['r', relay]);
  assertTemplateTags(tags);
  return {
    kind: NIP29_GROUP_LIST_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseGroupList(event: unknown): GroupList | null {
  const core = readEventCore(event, NIP29_GROUP_LIST_KIND);
  if (!core) return null;
  const entries: GroupListEntry[] = [];
  const seen = new Set<string>();
  for (const tag of tagsNamed(core.tags, 'group')) {
    const groupId = tag[1];
    const relay = normalizeWssRelayUrl(tag[2] ?? '');
    if (!isValidNip29GroupId(groupId) || !relay) continue;
    if (entries.length >= MAX_NIP29_GROUP_LIST_ENTRIES) return null;
    const key = `${groupId}\n${relay}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const entry: GroupListEntry = { groupId, relayUrl: relay };
    const name = cleanText(tag[3], 200);
    if (name) entry.name = name;
    entries.push(entry);
  }
  const relays: string[] = [];
  for (const tag of tagsNamed(core.tags, 'r')) {
    const relay = normalizeWssRelayUrl(tag[1] ?? '');
    if (relay && !relays.includes(relay)) relays.push(relay);
  }
  const result: GroupList = {
    kind: NIP29_GROUP_LIST_KIND,
    entries,
    relays,
    createdAt: core.createdAt,
  };
  if (core.id) result.id = core.id;
  if (core.pubkey) result.pubkey = core.pubkey;
  return result;
}

/** Move a group's kind 10009 entry to another relay, preserving other entries. */
export function mergeGroupListEntryForRelay(
  entries: readonly GroupListEntry[],
  input: { groupId: string; relayUrl: string; name?: string },
): GroupListEntry[] {
  const groupId = assertGroupId(input.groupId);
  const relayUrl = normalizeWssRelayUrl(input.relayUrl);
  if (!relayUrl) throw new Error('Migration relay must be an allowed wss:// relay');
  const existingName = entries.find((entry) => entry.groupId === groupId && entry.name)?.name;
  const remaining = entries
    .filter((entry) => entry.groupId !== groupId)
    .map((entry) => ({ ...entry }));
  const name = input.name ?? existingName;
  const next: GroupListEntry[] = [
    ...remaining,
    { groupId, relayUrl, ...(name ? { name } : {}) },
  ];
  if (next.length > MAX_NIP29_GROUP_LIST_ENTRIES) {
    next.splice(0, next.length - MAX_NIP29_GROUP_LIST_ENTRIES);
  }
  return next;
}

export interface ParsedGroupReference {
  groupId: string;
  relayUrl: string;
  relaySelfPubkey: string;
  invite?: string;
  base: string;
}

export function parseGroupReference(input: string, fallbackRelay?: string): ParsedGroupReference | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 4096 || /\s/.test(trimmed) || hasControlChars(trimmed)) return null;
  const queryIndex = trimmed.indexOf('?');
  const base = queryIndex === -1 ? trimmed : trimmed.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : trimmed.slice(queryIndex + 1);
  if (!/^naddr1[0-9a-z]+$/i.test(base)) return null;
  let decoded: ReturnType<typeof nip19.decode>;
  try {
    decoded = nip19.decode(base.toLowerCase());
  } catch {
    return null;
  }
  if (decoded.type !== 'naddr') return null;
  const data = decoded.data;
  if (data.kind !== NIP29_GROUP_METADATA_KIND) return null;
  if (!isValidNip29GroupId(data.identifier)) return null;
  if (!isHex64(data.pubkey)) return null;
  const relayHints = Array.isArray(data.relays) ? data.relays : [];
  let relayUrl: string | null = null;
  for (const hint of relayHints) {
    if (typeof hint !== 'string') continue;
    const normalized = normalizeWssRelayUrl(hint);
    if (normalized) {
      relayUrl = normalized;
      break;
    }
  }
  if (!relayUrl && fallbackRelay) relayUrl = normalizeWssRelayUrl(fallbackRelay);
  if (!relayUrl) return null;
  let invite: string | undefined;
  if (query) {
    const params = new URLSearchParams(query);
    if (params.has('invite')) {
      try {
        invite = assertInviteCode(params.get('invite') ?? '');
      } catch {
        return null;
      }
    }
  }
  const result: ParsedGroupReference = {
    groupId: data.identifier,
    relayUrl,
    relaySelfPubkey: normalizeHex64(data.pubkey),
    base: base.toLowerCase(),
  };
  if (invite) result.invite = invite;
  return result;
}

export function buildGroupReference(input: {
  groupId: string;
  relaySelfPubkey: string;
  relayUrl: string;
  invite?: string;
}): string {
  const groupId = assertGroupId(input.groupId);
  const relaySelfPubkey = assertPubkey(input.relaySelfPubkey, 'Relay self pubkey');
  const relayUrl = normalizeWssRelayUrl(input.relayUrl);
  if (!relayUrl) throw new Error('Group reference relay must be an allowed wss:// relay');
  const base = nip19.naddrEncode({
    identifier: groupId,
    pubkey: relaySelfPubkey,
    kind: NIP29_GROUP_METADATA_KIND,
    relays: [relayUrl],
  });
  if (input.invite !== undefined && input.invite !== '') {
    return `${base}?invite=${encodeURIComponent(assertInviteCode(input.invite))}`;
  }
  return base;
}

export interface SubgroupNode {
  groupId: string;
  metadata: GroupMetadata;
  children: SubgroupNode[];
  parentId?: string;
}

export interface SubgroupTree {
  roots: SubgroupNode[];
  byId: Map<string, SubgroupNode>;
  orphans: SubgroupNode[];
  cycles: string[];
}

/** Build a subgroup tree scoped to one relay's kind:39000 events. */
export function buildSubgroupTree(metadataList: readonly GroupMetadata[]): SubgroupTree {
  const newest = new Map<string, GroupMetadata>();
  for (const metadata of metadataList) {
    const existing = newest.get(metadata.groupId);
    if (!existing || metadata.createdAt > existing.createdAt
      || (metadata.createdAt === existing.createdAt && (metadata.id ?? '') > (existing.id ?? ''))) {
      newest.set(metadata.groupId, metadata);
    }
  }
  const nodes = new Map<string, SubgroupNode>();
  for (const [groupId, metadata] of newest) {
    const node: SubgroupNode = { groupId, metadata, children: [] };
    if (metadata.parent !== undefined) node.parentId = metadata.parent;
    nodes.set(groupId, node);
  }

  const cycles: string[] = [];
  const cycleSet = new Set<string>();
  for (const startId of nodes.keys()) {
    const path: string[] = [];
    const seen = new Set<string>();
    let current: string | undefined = startId;
    while (current) {
      if (seen.has(current)) {
        const start = path.indexOf(current);
        for (const id of path.slice(start)) cycleSet.add(id);
        break;
      }
      seen.add(current);
      path.push(current);
      const parentId: string | undefined = nodes.get(current)?.parentId;
      current = parentId && nodes.has(parentId) && parentId !== current ? parentId : undefined;
    }
  }
  for (const id of cycleSet) cycles.push(id);
  cycles.sort();

  const orphans: SubgroupNode[] = [];
  const attached = new Set<string>();
  for (const node of nodes.values()) {
    if (cycleSet.has(node.groupId)) continue;
    const parentId: string | undefined = node.parentId;
    if (!parentId) continue;
    const parent = nodes.get(parentId);
    if (!parent || parent.groupId === node.groupId) {
      orphans.push(node);
      continue;
    }
    parent.children.push(node);
    attached.add(node.groupId);
  }

  for (const parent of nodes.values()) {
    const order = parent.metadata.children;
    parent.children.sort((a, b) => {
      const ai = order.indexOf(a.groupId);
      const bi = order.indexOf(b.groupId);
      if (ai !== -1 || bi !== -1) {
        if (ai === -1) return 1;
        if (bi === -1) return -1;
        return ai - bi;
      }
      return a.groupId.localeCompare(b.groupId);
    });
  }

  const roots: SubgroupNode[] = [];
  for (const node of nodes.values()) {
    if (attached.has(node.groupId)) continue;
    if (node.parentId && !cycleSet.has(node.groupId)) {
      if (!nodes.has(node.parentId)) {
        // Orphan with a missing parent is shown as a root.
        roots.push(node);
        continue;
      }
    }
    roots.push(node);
  }
  roots.sort((a, b) => a.metadata.name.localeCompare(b.metadata.name) || a.groupId.localeCompare(b.groupId));
  orphans.sort((a, b) => a.groupId.localeCompare(b.groupId));
  return { roots, byId: nodes, orphans, cycles };
}

export interface GroupListSourceEvent {
  event: unknown;
  pubkey?: string;
  role?: 'admin' | 'friend' | 'self' | 'unknown';
}

export interface GroupMigrationWarning {
  groupId: string;
  currentRelayUrl: string;
  newRelayUrl: string;
  sources: Array<{ pubkey: string; role: 'admin' | 'friend' | 'self' | 'unknown'; createdAt: number }>;
  message: string;
}

/** Detect kind:10009 entries that point a group at a different relay. */
export function detectGroupMigrationWarnings(input: {
  groupId: string;
  currentRelayUrl: string;
  sources: readonly GroupListSourceEvent[];
}): GroupMigrationWarning[] {
  if (!isValidNip29GroupId(input.groupId)) return [];
  const current = normalizeWssRelayUrl(input.currentRelayUrl);
  if (!current) return [];
  const byRelay = new Map<string, GroupMigrationWarning>();
  for (const source of input.sources) {
    const role = source.role ?? 'unknown';
    if (role === 'unknown') continue;
    const parsed = parseGroupList(source.event);
    if (!parsed) continue;
    const sourcePubkey = source.pubkey && isHex64(source.pubkey)
      ? normalizeHex64(source.pubkey)
      : parsed.pubkey ?? '';
    for (const entry of parsed.entries) {
      if (entry.groupId !== input.groupId) continue;
      if (entry.relayUrl === current) continue;
      let warning = byRelay.get(entry.relayUrl);
      if (!warning) {
        warning = {
          groupId: input.groupId,
          currentRelayUrl: current,
          newRelayUrl: entry.relayUrl,
          sources: [],
          message: `Group "${entry.name || input.groupId}" may have moved or been forked to ${entry.relayUrl}`,
        };
        byRelay.set(entry.relayUrl, warning);
      }
      if (!warning.sources.some((s) => s.pubkey === sourcePubkey && s.role === role)) {
        warning.sources.push({ pubkey: sourcePubkey, role, createdAt: parsed.createdAt });
      }
    }
  }
  const warnings = [...byRelay.values()];
  warnings.sort((a, b) => {
    const aLatest = Math.max(0, ...a.sources.map((s) => s.createdAt));
    const bLatest = Math.max(0, ...b.sources.map((s) => s.createdAt));
    return bLatest - aLatest || a.newRelayUrl.localeCompare(b.newRelayUrl);
  });
  return warnings;
}

export type RelayOkErrorKind =
  | 'duplicate'
  | 'pending'
  | 'closed'
  | 'payment'
  | 'auth'
  | 'restricted'
  | 'invalid'
  | 'blocked'
  | 'rate-limited'
  | 'other';

/** Classify NIP-29 relay OK rejection text for clear UI surfacing. */
export function classifyRelayOkError(message: string): RelayOkErrorKind {
  const text = message.trim();
  if (/^duplicate\b/i.test(text) || /\bduplicate\b/i.test(text)) return 'duplicate';
  if (/\bpending\b|\breview\b|\bwaitlist\b/i.test(text)) return 'pending';
  if (/\bclosed\b/i.test(text)) return 'closed';
  if (/\bpayment\b|\bpaid\b|\bpay\b|\bfee\b|\binvoice\b|\bsubscription\b/i.test(text)) return 'payment';
  if (/auth-required|\bauth\b/i.test(text)) return 'auth';
  if (/\brestricted\b|\bnot a member\b|\bforbidden\b/i.test(text)) return 'restricted';
  if (/\bblocked\b|\bbanned\b/i.test(text)) return 'blocked';
  if (/\brate.?limit|\bslow down\b/i.test(text)) return 'rate-limited';
  if (/\binvalid\b|\bmalformed\b|\bbad\b/i.test(text)) return 'invalid';
  return 'other';
}

// ── Bounded in-memory queues and group records ────────────────────

export interface Nip29PendingQueue<T> {
  items: T[];
  bytes: number;
  dropped: number;
}

export function createNip29PendingQueue<T>(): Nip29PendingQueue<T> {
  return { items: [], bytes: 0, dropped: 0 };
}

/** Conservative UTF-16 byte estimate for one event before it is buffered. */
export function estimateNip29EventBytes(event: unknown): number {
  try {
    return JSON.stringify(event).length * 2;
  } catch {
    return MAX_NIP29_PENDING_META_BYTES + 1;
  }
}

export function enqueueNip29PendingEvent<T>(
  queue: Nip29PendingQueue<T>,
  item: T,
  sizeBytes: number,
  maxItems = MAX_NIP29_PENDING_META_EVENTS,
  maxBytes = MAX_NIP29_PENDING_META_BYTES,
): boolean {
  const size = Number.isFinite(sizeBytes) && sizeBytes > 0 ? Math.ceil(sizeBytes) : 1;
  if (queue.items.length >= maxItems || queue.bytes + size > maxBytes) {
    queue.dropped += 1;
    return false;
  }
  queue.items.push(item);
  queue.bytes += size;
  return true;
}

export function drainNip29PendingQueue<T>(queue: Nip29PendingQueue<T>): T[] {
  const items = queue.items;
  queue.items = [];
  queue.bytes = 0;
  return items;
}

/**
 * Insert or replace a newest-per-group record while capping distinct groups.
 * When full, the oldest stored group (by createdAt then id) is dropped.
 */
export function upsertBoundedGroupRecord<T extends { groupId: string; createdAt: number; id?: string }>(
  record: Record<string, T>,
  value: T,
  maxEntries = MAX_NIP29_STORED_GROUPS,
): Record<string, T> {
  const limit = Math.max(1, Math.floor(maxEntries));
  const existing = getOwnRecordValue(record, value.groupId);
  if (existing) {
    if (!isNewerNip01Replaceable(existing.createdAt, existing.id, value.createdAt, value.id)) return record;
    return setOwnRecordValue(record, value.groupId, value);
  }
  if (Object.keys(record).length < limit) {
    return setOwnRecordValue(record, value.groupId, value);
  }
  const oldest = Object.entries(record).sort((a, b) => {
    const byTime = a[1].createdAt - b[1].createdAt;
    if (byTime !== 0) return byTime;
    return (a[1].id ?? '').localeCompare(b[1].id ?? '') || a[0].localeCompare(b[0]);
  })[0];
  let next = { ...record };
  if (oldest) {
    const trimmed = { ...next };
    delete trimmed[oldest[0]];
    next = trimmed;
  }
  return setOwnRecordValue(next, value.groupId, value);
}

export function upsertBoundedListEvent(
  record: Record<string, Event>,
  event: Event,
  maxEntries = MAX_NIP29_LIST_EVENTS,
): Record<string, Event> {
  const limit = Math.max(1, Math.floor(maxEntries));
  const existing = getOwnRecordValue(record, event.pubkey);
  if (existing) {
    if (!isNewerNip01Replaceable(existing.created_at, existing.id, event.created_at, event.id)) return record;
    return setOwnRecordValue(record, event.pubkey, event);
  }
  if (Object.keys(record).length < limit) {
    return setOwnRecordValue(record, event.pubkey, event);
  }
  const oldest = Object.entries(record).sort((a, b) => {
    const byTime = a[1].created_at - b[1].created_at;
    if (byTime !== 0) return byTime;
    return (a[1].id ?? '').localeCompare(b[1].id ?? '') || a[0].localeCompare(b[0]);
  })[0];
  let next = { ...record };
  if (oldest) {
    const trimmed = { ...next };
    delete trimmed[oldest[0]];
    next = trimmed;
  }
  return setOwnRecordValue(next, event.pubkey, event);
}

/** Drop the oldest group key when opening a new group stream beyond the cap. */
export function prepareBoundedGroupMap<T>(
  record: Record<string, T>,
  groupId: string,
  maxGroups = MAX_NIP29_GROUP_STREAM_GROUPS,
): Record<string, T> {
  const limit = Math.max(1, Math.floor(maxGroups));
  if (isOwnRecordKey(record, groupId)) return record;
  const keys = Object.keys(record);
  if (keys.length < limit) return record;
  const next = { ...record };
  for (const key of keys.slice(0, keys.length - limit + 1)) delete next[key];
  return next;
}

export function orderNip29MigrationAuthors(input: {
  selfPubkey?: string | null;
  friendPubkeys?: readonly string[];
  relayAdminPubkeys?: readonly string[];
  maxAuthors?: number;
}): string[] {
  const max = Math.max(1, Math.min(MAX_NIP29_MIGRATION_AUTHORS, Math.floor(input.maxAuthors ?? MAX_NIP29_MIGRATION_AUTHORS)));
  const result: string[] = [];
  const add = (raw: string | null | undefined) => {
    if (!raw || !isHex64(raw)) return;
    const pubkey = normalizeHex64(raw);
    if (result.includes(pubkey)) return;
    result.push(pubkey);
  };
  add(input.selfPubkey);
  for (const pubkey of [...(input.friendPubkeys ?? [])].sort()) add(pubkey);
  for (const pubkey of [...(input.relayAdminPubkeys ?? [])].sort()) add(pubkey);
  return result.slice(0, max);
}

// ── Persisted admin cache (scoped by relay + group) ───────────────

export interface CachedGroupAdmins {
  relayUrl: string;
  groupId: string;
  admins: string[];
  updatedAt: number;
  id?: string;
}

function normalizeCachedGroupAdmins(raw: unknown): CachedGroupAdmins | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.relayUrl !== 'string' || typeof raw.groupId !== 'string') return null;
  const relayUrl = normalizeWssRelayUrl(raw.relayUrl);
  if (!relayUrl || !isValidNip29GroupId(raw.groupId)) return null;
  if (!Array.isArray(raw.admins)) return null;
  const admins: string[] = [];
  for (const admin of raw.admins) {
    if (!isHex64(admin)) continue;
    const pubkey = normalizeHex64(admin);
    if (!admins.includes(pubkey)) admins.push(pubkey);
    if (admins.length >= MAX_NIP29_CACHED_ADMINS_PER_GROUP) break;
  }
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
    ? Math.floor(raw.updatedAt)
    : 0;
  const result: CachedGroupAdmins = { relayUrl, groupId: raw.groupId, admins, updatedAt };
  if (isHex64(raw.id)) result.id = normalizeHex64(raw.id);
  return result;
}

function pruneAdminCache(records: readonly CachedGroupAdmins[]): CachedGroupAdmins[] {
  const byKey = new Map<string, CachedGroupAdmins>();
  for (const record of records) {
    const normalized = normalizeCachedGroupAdmins(record);
    if (!normalized) continue;
    const key = `${normalized.relayUrl}\n${normalized.groupId}`;
    const existing = byKey.get(key);
    if (!existing || isNewerNip01Replaceable(existing.updatedAt, existing.id, normalized.updatedAt, normalized.id)) {
      byKey.set(key, normalized);
    }
  }
  const sorted = [...byKey.values()].sort((a, b) => b.updatedAt - a.updatedAt
    || a.relayUrl.localeCompare(b.relayUrl)
    || a.groupId.localeCompare(b.groupId))
    .slice(0, MAX_NIP29_CACHED_ADMIN_GROUPS);
  while (sorted.length > 0 && JSON.stringify(sorted).length > MAX_NIP29_CACHED_ADMIN_CACHE_BYTES) {
    sorted.pop();
  }
  return sorted;
}

export function parseGroupAdminCache(raw: unknown): CachedGroupAdmins[] {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw || raw.length > MAX_NIP29_CACHED_ADMIN_CACHE_BYTES * 2) return [];
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const records: CachedGroupAdmins[] = [];
  for (const item of parsed.slice(0, MAX_NIP29_CACHED_ADMIN_GROUPS * 2)) {
    const normalized = normalizeCachedGroupAdmins(item);
    if (normalized) records.push(normalized);
  }
  return pruneAdminCache(records);
}

export function serializeGroupAdminCache(records: readonly CachedGroupAdmins[]): string {
  return JSON.stringify(pruneAdminCache(records));
}

export function upsertGroupAdminCache(
  records: readonly CachedGroupAdmins[],
  input: { relayUrl: string; groupId: string; admins: readonly string[]; updatedAt?: number; id?: string },
): CachedGroupAdmins[] {
  const incoming = normalizeCachedGroupAdmins({
    relayUrl: input.relayUrl,
    groupId: input.groupId,
    admins: input.admins,
    updatedAt: input.updatedAt ?? Math.floor(Date.now() / 1000),
    id: input.id,
  });
  const base = pruneAdminCache(records);
  if (!incoming) return base;
  const existing = base.find((record) => record.relayUrl === incoming.relayUrl && record.groupId === incoming.groupId);
  if (existing && !isNewerNip01Replaceable(existing.updatedAt, existing.id, incoming.updatedAt, incoming.id)) return base;
  const withoutGroup = base.filter((record) => !(record.relayUrl === incoming.relayUrl && record.groupId === incoming.groupId));
  if (incoming.admins.length === 0) return pruneAdminCache(withoutGroup);
  return pruneAdminCache([...withoutGroup, incoming]);
}

export function cachedAdminPubkeys(
  records: readonly CachedGroupAdmins[],
  filter: { relayUrl?: string; groupId?: string } = {},
): string[] {
  const relayUrl = filter.relayUrl ? normalizeWssRelayUrl(filter.relayUrl) : null;
  if (filter.relayUrl && !relayUrl) return [];
  const result: string[] = [];
  for (const record of records) {
    if (relayUrl && record.relayUrl !== relayUrl) continue;
    if (filter.groupId && record.groupId !== filter.groupId) continue;
    for (const admin of record.admins) {
      if (!result.includes(admin)) result.push(admin);
    }
  }
  return result;
}

export function cachedGroupIds(
  records: readonly CachedGroupAdmins[],
  filter: { relayUrl?: string } = {},
): string[] {
  const relayUrl = filter.relayUrl ? normalizeWssRelayUrl(filter.relayUrl) : null;
  if (filter.relayUrl && !relayUrl) return [];
  const result: string[] = [];
  for (const record of records) {
    if (relayUrl && record.relayUrl !== relayUrl) continue;
    if (!result.includes(record.groupId)) result.push(record.groupId);
  }
  return result;
}

export function cachedAdminsForGroup(
  records: readonly CachedGroupAdmins[],
  groupId: string,
  relayUrl?: string | null,
): string[] {
  if (!isValidNip29GroupId(groupId)) return [];
  if (relayUrl !== undefined && relayUrl !== null) {
    const normalizedRelay = normalizeWssRelayUrl(relayUrl);
    if (!normalizedRelay) return [];
    return cachedAdminPubkeys(records, { relayUrl: normalizedRelay, groupId });
  }
  return cachedAdminPubkeys(records, { groupId });
}

function defaultOutboxRelays(): string[] {
  const relays: string[] = [];
  for (const raw of NIP29_DEFAULT_OUTBOX_RELAYS) {
    const normalized = normalizeWssRelayUrl(raw);
    if (normalized && !relays.includes(normalized)) relays.push(normalized);
  }
  return relays.slice(0, MAX_NIP29_OUTBOX_RELAYS);
}

/** Parse configured read/outbox relays for NIP-29 migration checks, bounded. */
export function collectNip29OutboxRelays(config: unknown): string[] {
  let parsed: unknown = config;
  if (typeof config === 'string') {
    if (!config || config.length > 500000) return defaultOutboxRelays();
    try {
      parsed = JSON.parse(config);
    } catch {
      return defaultOutboxRelays();
    }
  }
  const hasRelayConfig = isRecord(parsed)
    && isRecord(parsed.relayMetadata)
    && Array.isArray(parsed.relayMetadata.relays);
  if (!hasRelayConfig) return defaultOutboxRelays();
  const relays: string[] = [];
  for (const entry of (parsed as { relayMetadata: { relays: unknown[] } }).relayMetadata.relays.slice(0, 100)) {
    if (!isRecord(entry) || entry.read === false || typeof entry.url !== 'string') continue;
    const normalized = normalizeWssRelayUrl(entry.url);
    if (!normalized || relays.includes(normalized)) continue;
    relays.push(normalized);
    if (relays.length >= MAX_NIP29_OUTBOX_RELAYS) break;
  }
  return relays;
}

export function isNip29RelaySelfMismatch(
  expected: string | null | undefined,
  actual: string | null | undefined,
): boolean {
  if (!expected || !actual) return false;
  if (!isHex64(expected) || !isHex64(actual)) return false;
  return expected.toLowerCase() !== actual.toLowerCase();
}

export function isNip29AuthRetryable(message: string, authPending: boolean): boolean {
  return /auth-required/i.test(message) || authPending;
}

export function relayOkErrorLabel(kind: RelayOkErrorKind): string {
  switch (kind) {
    case 'duplicate': return 'Duplicate';
    case 'pending': return 'Pending review';
    case 'closed': return 'Group closed';
    case 'payment': return 'Payment required';
    case 'auth': return 'Authentication required';
    case 'restricted': return 'Not allowed';
    case 'invalid': return 'Invalid request';
    case 'blocked': return 'Blocked';
    case 'rate-limited': return 'Rate limited';
    default: return 'Relay rejected';
  }
}
