// NIP-43: Relay Access Metadata and Requests.
// Draft relay NIP: roles (33534), membership list (13534 / 28935),
// add/remove member (8000/8001), join claim (28934), leave (28936).

export const NIP43_ROLE_KIND = 33534;
export const NIP43_MEMBERS_KIND = 13534;
export const NIP43_MEMBERS_ALT_KIND = 28935;
export const NIP43_ADD_MEMBER_KIND = 8000;
export const NIP43_REMOVE_MEMBER_KIND = 8001;
export const NIP43_JOIN_REQUEST_KIND = 28934;
export const NIP43_LEAVE_REQUEST_KIND = 28936;

const HEX64_RE = /^[0-9a-f]{64}$/i;

export interface RelayRole {
  id: string;
  label?: string;
  description?: string;
  color?: number;
  order?: number;
  pubkey: string;
  createdAt: number;
}

export interface RelayMember {
  pubkey: string;
  roles: string[];
}

export interface RelayMembershipList {
  pubkey: string;
  createdAt: number;
  members: RelayMember[];
}

export interface RelayMemberChange {
  kind: typeof NIP43_ADD_MEMBER_KIND | typeof NIP43_REMOVE_MEMBER_KIND;
  pubkey: string;
  member: string;
  createdAt: number;
}

function tagList(tags: unknown): string[][] | null {
  if (!Array.isArray(tags)) return null;
  if (!tags.every((t) => Array.isArray(t) && t.every((cell) => typeof cell === 'string'))) return null;
  return tags as string[][];
}

function cleanText(value: string | undefined, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  let clean = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    clean += code < 0x20 || code === 0x7f ? ' ' : ch;
  }
  clean = clean.trim().slice(0, max);
  return clean || undefined;
}

function hasProtectedTag(tags: string[][]): boolean {
  return tags.some((t) => t[0] === '-');
}

/** True when a NIP-11 document advertises NIP-43 in supported_nips. */
export function relaySupportsNip43(supportedNips: unknown): boolean {
  if (!Array.isArray(supportedNips)) return false;
  return supportedNips.some((n) => String(n).replace(/^NIP-/i, '') === '43');
}

/** Parse a relay-authored role definition (kind 33534). */
export function parseRelayRole(
  event: { kind?: number; pubkey?: string; created_at?: number; tags?: unknown },
  relaySelf: string,
): RelayRole | null {
  if (event.kind !== NIP43_ROLE_KIND || typeof event.pubkey !== 'string' || typeof event.created_at !== 'number') return null;
  if (!relaySelf || event.pubkey.toLowerCase() !== relaySelf.toLowerCase()) return null;
  const tags = tagList(event.tags);
  if (!tags || !hasProtectedTag(tags)) return null;
  const id = tags.find((t) => t[0] === 'd')?.[1]?.trim();
  if (!id || id.length > 128) return null;
  const colorRaw = tags.find((t) => t[0] === 'color')?.[1];
  const orderRaw = tags.find((t) => t[0] === 'order')?.[1];
  const color = colorRaw !== undefined && /^\d+$/.test(colorRaw) ? Number(colorRaw) : undefined;
  const order = orderRaw !== undefined && /^-?\d+$/.test(orderRaw) ? Number(orderRaw) : undefined;
  return {
    id,
    label: cleanText(tags.find((t) => t[0] === 'label')?.[1], 100),
    description: cleanText(tags.find((t) => t[0] === 'description')?.[1], 500),
    ...(color !== undefined && color >= 0 && color <= 360 ? { color } : {}),
    ...(order !== undefined ? { order } : {}),
    pubkey: event.pubkey.toLowerCase(),
    createdAt: event.created_at,
  };
}

/** Parse a relay-authored membership list (kind 13534, or kind 28935). */
export function parseRelayMembershipList(
  event: { kind?: number; pubkey?: string; created_at?: number; tags?: unknown },
  relaySelf: string,
): RelayMembershipList | null {
  if (event.kind !== NIP43_MEMBERS_KIND && event.kind !== NIP43_MEMBERS_ALT_KIND) return null;
  if (typeof event.pubkey !== 'string' || typeof event.created_at !== 'number') return null;
  if (!relaySelf || event.pubkey.toLowerCase() !== relaySelf.toLowerCase()) return null;
  const tags = tagList(event.tags);
  if (!tags || !hasProtectedTag(tags)) return null;
  const seen = new Map<string, Set<string>>();
  for (const tag of tags) {
    if (tag[0] !== 'member' || typeof tag[1] !== 'string') continue;
    const member = tag[1].toLowerCase();
    if (!HEX64_RE.test(member)) continue;
    let roles = seen.get(member);
    if (!roles) {
      roles = new Set();
      seen.set(member, roles);
    }
    for (const role of tag.slice(2)) {
      const clean = cleanText(role, 128);
      if (clean) roles.add(clean);
    }
  }
  if (seen.size === 0) return null;
  return {
    pubkey: event.pubkey.toLowerCase(),
    createdAt: event.created_at,
    members: [...seen.entries()].map(([pubkey, roles]) => ({ pubkey, roles: [...roles] })),
  };
}

/** Parse relay-authored add/remove member events (8000 / 8001). */
export function parseRelayMemberChange(
  event: { kind?: number; pubkey?: string; created_at?: number; tags?: unknown },
  relaySelf: string,
): RelayMemberChange | null {
  if (event.kind !== NIP43_ADD_MEMBER_KIND && event.kind !== NIP43_REMOVE_MEMBER_KIND) return null;
  if (typeof event.pubkey !== 'string' || typeof event.created_at !== 'number') return null;
  if (!relaySelf || event.pubkey.toLowerCase() !== relaySelf.toLowerCase()) return null;
  const tags = tagList(event.tags);
  if (!tags || !hasProtectedTag(tags)) return null;
  const member = tags.find((t) => t[0] === 'p')?.[1]?.toLowerCase();
  if (!member || !HEX64_RE.test(member)) return null;
  return {
    kind: event.kind,
    pubkey: event.pubkey.toLowerCase(),
    member,
    createdAt: event.created_at,
  };
}

/** Kind 28934 join request carrying an invite claim code. */
export function buildNip43JoinRequestTemplate(
  claim: string,
  createdAt = Math.floor(Date.now() / 1000),
): { kind: typeof NIP43_JOIN_REQUEST_KIND; content: string; tags: string[][]; created_at: number } {
  const clean = cleanText(claim, 256);
  if (!clean) throw new Error('Invite claim code is required');
  return {
    kind: NIP43_JOIN_REQUEST_KIND,
    content: '',
    tags: [['-'], ['claim', clean]],
    created_at: createdAt,
  };
}

/** Kind 28936 leave request. */
export function buildNip43LeaveRequestTemplate(
  createdAt = Math.floor(Date.now() / 1000),
): { kind: typeof NIP43_LEAVE_REQUEST_KIND; content: string; tags: string[][]; created_at: number } {
  return {
    kind: NIP43_LEAVE_REQUEST_KIND,
    content: '',
    tags: [['-']],
    created_at: createdAt,
  };
}

/** Combine relay member list and relay add/remove log into current members. */
export function currentRelayMembers(
  list: RelayMembershipList | null,
  changes: RelayMemberChange[],
): RelayMember[] {
  const members = new Map<string, Set<string>>();
  for (const member of list?.members || []) {
    members.set(member.pubkey, new Set(member.roles));
  }
  const sorted = [...changes].sort((a, b) => a.createdAt - b.createdAt);
  for (const change of sorted) {
    if (change.kind === NIP43_ADD_MEMBER_KIND) {
      if (!members.has(change.member)) members.set(change.member, new Set());
    } else {
      members.delete(change.member);
    }
  }
  return [...members.entries()].map(([pubkey, roles]) => ({ pubkey, roles: [...roles] }));
}
