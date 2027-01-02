import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, type Event } from 'nostr-tools';
import { normalizeWssRelayUrl } from './relayPolicy';
import {
  buildCreateGroupTemplate,
  buildCreateInviteTemplate,
  buildDeleteEventTemplate,
  buildDeleteGroupTemplate,
  buildEditMetadataTemplate,
  buildGroupAdminsTemplate,
  buildGroupListTemplate,
  buildGroupMembersTemplate,
  buildGroupMessageTemplate,
  buildGroupMetadataTemplate,
  buildGroupPinsTemplate,
  buildGroupReference,
  buildGroupRolesTemplate,
  buildJoinRequestTemplate,
  buildLeaveRequestTemplate,
  buildPutUserTemplate,
  buildRemoveUserTemplate,
  buildUpdatePinListTemplate,
  buildSubgroupTree,
  cachedAdminPubkeys,
  cachedAdminsForGroup,
  cachedGroupIds,
  canProcessNip29Event,
  classifyRelayOkError,
  collectNip29OutboxRelays,
  createNip29PendingQueue,
  deriveGroupMembership,
  detectGroupMigrationWarnings,
  drainNip29PendingQueue,
  enqueueNip29PendingEvent,
  estimateNip29EventBytes,
  getMembershipState,
  isGroupAdmin,
  isNewerNip01Replaceable,
  isNip29AuthRetryable,
  isNip29RelaySelfMismatch,
  isOwnRecordKey,
  isValidNip29GroupId,
  mergeGroupListEntryForRelay,
  orderNip29MigrationAuthors,
  parseGroupAdminCache,
  parseGroupAdmins,
  parseGroupList,
  parseGroupMembers,
  parseGroupMessage,
  parseGroupMetadata,
  parseGroupModerationEvent,
  parseGroupPins,
  parseGroupReference,
  parseGroupRoles,
  prepareBoundedGroupMap,
  selectPreviousRefs,
  serializeGroupAdminCache,
  upsertBoundedGroupRecord,
  upsertBoundedListEvent,
  upsertGroupAdminCache,
  validateNip29SignedEvent,
  NIP29_CHAT_KIND,
  NIP29_CREATE_GROUP_KIND,
  NIP29_DELETE_EVENT_KIND,
  NIP29_DELETE_GROUP_KIND,
  NIP29_EDIT_METADATA_KIND,
  NIP29_GROUP_LIST_KIND,
  NIP29_JOIN_KIND,
  NIP29_LEAVE_KIND,
  NIP29_UPDATE_PIN_LIST_KIND,
  MAX_NIP29_CACHED_ADMIN_CACHE_BYTES,
  MAX_NIP29_CACHED_ADMIN_GROUPS,
  MAX_NIP29_EVENTS_PER_CONNECTION,
  MAX_NIP29_GROUP_LIST_ENTRIES,
  MAX_NIP29_GROUP_STREAM_GROUPS,
  MAX_NIP29_LIST_EVENTS,
  MAX_NIP29_MIGRATION_AUTHORS,
  MAX_NIP29_PINS,
  NIP29_DEFAULT_OUTBOX_RELAYS,
  type CachedGroupAdmins,
  type Nip29Template,
} from './nip29';

const hex = (c: string) => c.repeat(64);
const other = 'b'.repeat(64);
const relay = 'wss://groups.example.com/';
const relaySelf = hex('a');

describe('NIP-29 relay URL policy', () => {
  it('normalizes allowed wss relays and rejects insecure, credentialed or blocklisted URLs', () => {
    expect(normalizeWssRelayUrl('WSS://Groups.Example.COM:443')).toBe('wss://groups.example.com/');
    expect(normalizeWssRelayUrl('wss://groups.example.com/path#frag')).toBe('wss://groups.example.com/path');
    expect(normalizeWssRelayUrl('ws://groups.example.com')).toBeNull();
    expect(normalizeWssRelayUrl('wss://user:pass@groups.example.com')).toBeNull();
    expect(normalizeWssRelayUrl('wss://relay.bchnostr.com')).toBeNull();
    expect(normalizeWssRelayUrl('wss://groups.example.com')).toBe(relay);
  });
});

describe('NIP-29 group metadata and relay lists', () => {
  it('builds and parses 39000 flags, supported kinds, parent and ordered children', () => {
    const template = buildGroupMetadataTemplate({
      groupId: 'nostr',
      name: 'Nostr',
      about: 'NIP-29 talk',
      picture: 'https://example.com/pic.png',
      private: true,
      restricted: true,
      hidden: false,
      closed: true,
      livekit: true,
      supportedKinds: [9, 11, 9],
      parent: 'tech',
      children: ['nip29', 'relays'],
      createdAt: 100,
    });
    expect(template.tags).toContainEqual(['supported_kinds', '9', '11']);
    const parsed = parseGroupMetadata(template);
    expect(parsed).toMatchObject({
      groupId: 'nostr',
      name: 'Nostr',
      picture: 'https://example.com/pic.png',
      private: true,
      restricted: true,
      hidden: false,
      closed: true,
      livekit: true,
      supportedKinds: [9, 11],
      parent: 'tech',
      children: ['nip29', 'relays'],
    });
  });

  it('rejects unsafe URLs in metadata builders and sanitizes dangerous URLs in parsers', () => {
    expect(() => buildGroupMetadataTemplate({ groupId: 'nostr', banner: 'javascript:alert(1)' })).toThrow(/http/i);
    const raw = buildGroupMetadataTemplate({
      groupId: 'nostr',
      name: 'Nostr',
      private: true,
      restricted: true,
      closed: true,
      supportedKinds: [],
      parent: 'tech',
      children: ['nip29', 'relays'],
      createdAt: 100,
    });
    raw.tags.push(['picture', 'javascript:alert(1)']);
    raw.tags = raw.tags.filter((tag) => !(tag[0] === 'supported_kinds' && tag.length > 1));
    const parsed = parseGroupMetadata({ ...raw, pubkey: relaySelf, id: hex('1') });
    expect(parsed).toMatchObject({
      groupId: 'nostr',
      name: 'Nostr',
      private: true,
      restricted: true,
      closed: true,
      supportedKinds: [],
      parent: 'tech',
      children: ['nip29', 'relays'],
      createdAt: 100,
    });
    expect(parsed?.picture).toBeUndefined();
    expect(parseGroupMetadata({ ...raw, tags: raw.tags.filter((tag) => tag[0] !== 'parent').concat([['parent', 'nostr']]) })).toBeNull();
    expect(parseGroupMetadata({ ...raw, kind: 39001 })).toBeNull();
  });

  it('distinguishes absent supported_kinds (all) from empty supported_kinds (none)', () => {
    const all = buildGroupMetadataTemplate({ groupId: 'all', createdAt: 1 });
    const none = buildGroupMetadataTemplate({ groupId: 'av', supportedKinds: [], createdAt: 1 });
    expect(parseGroupMetadata(all)?.supportedKinds).toBeNull();
    expect(parseGroupMetadata(none)?.supportedKinds).toEqual([]);
  });

  it('builds and parses admins, members, roles and pins', () => {
    const admins = buildGroupAdminsTemplate({
      groupId: 'pizza',
      admins: [{ pubkey: relaySelf, roles: ['ceo', 'mod'] }, { pubkey: other, roles: [] }],
      content: 'admins',
      createdAt: 20,
    });
    expect(admins.kind).toBe(39001);
    const parsedAdmins = parseGroupAdmins(admins);
    expect(parsedAdmins?.admins).toEqual([
      { pubkey: relaySelf, roles: ['ceo', 'mod'] },
      { pubkey: other, roles: [] },
    ]);
    expect(isGroupAdmin(parsedAdmins, relaySelf)).toBe(true);
    expect(isGroupAdmin(parsedAdmins, hex('c'))).toBe(false);
    expect(parseGroupAdmins({ ...admins, tags: [['d', 'pizza'], ['p', 'not-hex']] })).toBeNull();

    const members = buildGroupMembersTemplate({ groupId: 'pizza', members: [other, other], createdAt: 21 });
    expect(parseGroupMembers(members)?.members).toEqual([other]);

    const roles = buildGroupRolesTemplate({
      groupId: 'pizza',
      roles: [{ name: 'ceo', description: 'Owner' }, { name: 'mod' }],
      createdAt: 22,
    });
    expect(roles.kind).toBe(39003);
    expect(parseGroupRoles(roles)?.roles).toEqual([
      { name: 'ceo', description: 'Owner' },
      { name: 'mod' },
    ]);

    const pins = buildGroupPinsTemplate({
      groupId: 'pizza',
      refs: [
        { type: 'e', value: hex('d') },
        { type: 'a', value: `30023:${other}:post` },
      ],
      createdAt: 23,
    });
    expect(pins.kind).toBe(39005);
    expect(parseGroupPins(pins)?.refs).toEqual([
      { type: 'e', value: hex('d') },
      { type: 'a', value: `30023:${other}:post` },
    ]);
    expect(parseGroupPins({
      kind: 39005,
      created_at: 1,
      content: '',
      tags: [['d', 'pizza'], ['a', `9:${other}:bad-kind`]],
    })).toBeNull();
  });

  it('rejects signed events with oversized tags or content before verification', () => {
    const sk = generateSecretKey();
    const signed = finalizeEvent({ kind: 9, created_at: 10, tags: [['h', 'g']], content: 'hi' }, sk);
    expect(validateNip29SignedEvent(signed)).toBe(true);
    expect(validateNip29SignedEvent({ ...signed, content: 'x'.repeat(70000) })).toBe(false);
    expect(validateNip29SignedEvent({
      ...signed,
      tags: Array.from({ length: 300 }, () => ['t', 'x']),
    })).toBe(false);
    expect(validateNip29SignedEvent({ ...signed, tags: [['h', 'g', ...Array(80).fill('x')]] })).toBe(false);
    expect(validateNip29SignedEvent({ ...signed, pubkey: 'bad' })).toBe(false);
  });
});

describe('NIP-29 messages, timeline refs, join and leave', () => {
  it('builds kind 9 with h and previous references and parses strict refs', () => {
    const template = buildGroupMessageTemplate({
      groupId: 'pizza',
      content: 'hello group',
      previousRefs: ['eb96c864', '2db75638', 'eb96c864'],
      createdAt: 30,
    });
    expect(template.kind).toBe(NIP29_CHAT_KIND);
    expect(template.tags).toEqual([['h', 'pizza'], ['previous', 'eb96c864', '2db75638']]);
    const parsed = parseGroupMessage(template, 'pizza');
    expect(parsed).toMatchObject({
      groupId: 'pizza',
      content: 'hello group',
      previousRefs: ['eb96c864', '2db75638'],
      createdAt: 30,
    });
    expect(parseGroupMessage(template, 'other')).toBeNull();
    expect(parseGroupMessage({
      kind: 9, created_at: 1, content: 'x', tags: [['h', 'pizza'], ['previous', 'NOTHEX!!']],
    })).toBeNull();
    expect(() => buildGroupMessageTemplate({ groupId: 'pizza', content: '' })).toThrow();
    expect(() => buildGroupMessageTemplate({ groupId: 'pizza', content: 'hi', previousRefs: ['abc'] })).toThrow();
  });

  it('selects up to 6 recent previous refs from the last 50 relay events excluding self', () => {
    const events = Array.from({ length: 60 }, (_, i) => ({
      id: i.toString(16).padStart(8, '0') + '0'.repeat(56),
      pubkey: i % 2 === 0 ? relaySelf : other,
    }));
    const refs = selectPreviousRefs(events, relaySelf, 6);
    expect(refs).toHaveLength(6);
    expect(refs[0]).toBe(events[59].id.slice(0, 8));
    expect(refs.every((r) => /^[0-9a-f]{8}$/.test(r))).toBe(true);
    const evenIds = new Set(events.filter((e) => e.pubkey === relaySelf).map((e) => e.id.slice(0, 8)));
    expect(refs.some((ref) => evenIds.has(ref))).toBe(false);
  });

  it('builds join 9021 with optional invite code and leave 9022', () => {
    const join = buildJoinRequestTemplate({ groupId: 'pizza', code: 'invite-1', reason: 'please', createdAt: 40 });
    expect(join.kind).toBe(NIP29_JOIN_KIND);
    expect(join.tags).toEqual([['h', 'pizza'], ['code', 'invite-1']]);
    expect(join.content).toBe('please');
    const leave = buildLeaveRequestTemplate({ groupId: 'pizza', reason: 'bye', createdAt: 41 });
    expect(leave.kind).toBe(NIP29_LEAVE_KIND);
    expect(leave.tags).toEqual([['h', 'pizza']]);
    expect(leave.content).toBe('bye');
    expect(() => buildJoinRequestTemplate({ groupId: 'pizza', code: 'bad code' })).toThrow();
  });
});

describe('NIP-29 moderation builders and membership', () => {
  it('builds all moderation kinds with h tags and required arguments', () => {
    expect(buildPutUserTemplate({ groupId: 'g', pubkey: other, roles: ['mod'], reason: 'added', createdAt: 1 }).tags)
      .toEqual([['h', 'g'], ['p', other, 'mod']]);
    expect(buildRemoveUserTemplate({ groupId: 'g', pubkey: other, createdAt: 1 }).tags).toEqual([['h', 'g'], ['p', other]]);
    const edit = buildEditMetadataTemplate({
      groupId: 'g', name: 'Group', about: 'About', parent: null, children: ['c1'], closed: true, createdAt: 2,
    });
    expect(edit.kind).toBe(NIP29_EDIT_METADATA_KIND);
    expect(edit.tags).toEqual([
      ['h', 'g'], ['name', 'Group'], ['about', 'About'], ['closed'], ['child', 'c1'],
    ]);
    expect(buildDeleteEventTemplate({ groupId: 'g', eventId: hex('e'), createdAt: 3 }).kind).toBe(NIP29_DELETE_EVENT_KIND);
    expect(buildCreateGroupTemplate({ groupId: 'g', createdAt: 4 }).kind).toBe(NIP29_CREATE_GROUP_KIND);
    expect(buildDeleteGroupTemplate({ groupId: 'g', createdAt: 5 }).kind).toBe(NIP29_DELETE_GROUP_KIND);
    const invite = buildCreateInviteTemplate({ groupId: 'g', code: 'inv-9', createdAt: 6 });
    expect(invite.tags).toEqual([['h', 'g'], ['code', 'inv-9']]);
    const pins = buildUpdatePinListTemplate({
      groupId: 'g', refs: [{ type: 'e', value: hex('f') }, { type: 'a', value: `30023:${other}:x` }], createdAt: 7,
    });
    expect(pins.kind).toBe(NIP29_UPDATE_PIN_LIST_KIND);
    expect(pins.tags).toEqual([['h', 'g'], ['e', hex('f')], ['a', `30023:${other}:x`]]);
    expect(buildUpdatePinListTemplate({ groupId: 'g', refs: [] }).tags).toEqual([['h', 'g']]);
  });

  it('parses moderation events and derives membership from newest 9000 vs 9001', () => {
    const put = buildPutUserTemplate({ groupId: 'g', pubkey: other, roles: ['moderator'], createdAt: 100 });
    expect(parseGroupModerationEvent(put)).toMatchObject({ kind: 9000, groupId: 'g', pubkey: other, roles: ['moderator'] });
    const remove = buildRemoveUserTemplate({ groupId: 'g', pubkey: other, createdAt: 200 });
    expect(parseGroupModerationEvent(remove)).toMatchObject({ kind: 9001, groupId: 'g', pubkey: other });
    expect(parseGroupModerationEvent({
      kind: NIP29_EDIT_METADATA_KIND,
      created_at: 1,
      content: '',
      tags: [['h', 'g'], ['parent', 'g']],
    })).toBeNull();
    expect(parseGroupModerationEvent({
      kind: NIP29_EDIT_METADATA_KIND,
      created_at: 1,
      content: '',
      tags: [['h', 'g'], ['parent', 'parent-group']],
    })?.kind).toBe(NIP29_EDIT_METADATA_KIND);

    const olderPut: Nip29Template = { ...put, created_at: 100, tags: [['h', 'g'], ['p', other, 'old']] };
    const newerRemove: Nip29Template = { ...remove, created_at: 200 };
    const newerPut: Nip29Template = { ...put, created_at: 300, tags: [['h', 'g'], ['p', other, 'new']] };
    expect(getMembershipState([olderPut, newerRemove], other, 'g')).toMatchObject({ isMember: false, roles: [], latestKind: 9001 });
    expect(getMembershipState([newerRemove, newerPut], other, 'g')).toMatchObject({ isMember: true, roles: ['new'], latestKind: 9000 });
    expect(getMembershipState([newerPut], other, 'other-group')).toMatchObject({ isMember: false, latestKind: null });
    expect(deriveGroupMembership([newerPut, { ...newerRemove, created_at: 400 }]).get(other)?.isMember).toBe(false);
  });
});

describe('NIP-29 subgroups scoped per relay', () => {
  it('builds a tree using parent/child tags and breaks cycles without losing nodes', () => {
    const root = parseGroupMetadata(buildGroupMetadataTemplate({
      groupId: 'tech', name: 'Tech', children: ['nostr'], createdAt: 1,
    }))!;
    const child = parseGroupMetadata(buildGroupMetadataTemplate({
      groupId: 'nostr', name: 'Nostr', parent: 'tech', children: ['nip29'], createdAt: 2,
    }))!;
    const grandchild = parseGroupMetadata(buildGroupMetadataTemplate({
      groupId: 'nip29', name: 'NIP-29', parent: 'nostr', createdAt: 3,
    }))!;
    const orphan = parseGroupMetadata(buildGroupMetadataTemplate({
      groupId: 'lost', name: 'Lost', parent: 'missing', createdAt: 4,
    }))!;
    const tree = buildSubgroupTree([grandchild, child, root, orphan]);
    expect(tree.roots.map((node) => node.groupId)).toEqual(['lost', 'tech']);
    expect(tree.roots.find((node) => node.groupId === 'tech')?.children.map((node) => node.groupId)).toEqual(['nostr']);
    expect(tree.roots[1].children[0].children.map((node) => node.groupId)).toEqual(['nip29']);
    expect(tree.orphans.map((node) => node.groupId)).toEqual(['lost']);

    const cycleA = parseGroupMetadata(buildGroupMetadataTemplate({ groupId: 'a', name: 'A', parent: 'b', createdAt: 1 }))!;
    const cycleB = parseGroupMetadata(buildGroupMetadataTemplate({ groupId: 'b', name: 'B', parent: 'a', createdAt: 1 }))!;
    const broken = buildSubgroupTree([cycleA, cycleB]);
    expect(broken.cycles).toEqual(['a', 'b']);
    expect(broken.roots).toHaveLength(2);
    expect(broken.byId.size).toBe(2);
  });

  it('orders children by the parent child tag order before unknown children', () => {
    const parent = parseGroupMetadata(buildGroupMetadataTemplate({
      groupId: 'p', name: 'P', children: ['c2', 'c1'], createdAt: 1,
    }))!;
    const c1 = parseGroupMetadata(buildGroupMetadataTemplate({ groupId: 'c1', parent: 'p', createdAt: 1 }))!;
    const c2 = parseGroupMetadata(buildGroupMetadataTemplate({ groupId: 'c2', parent: 'p', createdAt: 1 }))!;
    const c3 = parseGroupMetadata(buildGroupMetadataTemplate({ groupId: 'c3', parent: 'p', createdAt: 1 }))!;
    const tree = buildSubgroupTree([parent, c1, c2, c3]);
    expect(tree.roots[0].children.map((node) => node.groupId)).toEqual(['c2', 'c1', 'c3']);
  });
});

describe('NIP-29 kind 10009 lists, naddr and migration detection', () => {
  it('builds and parses kind 10009 group entries and relay hints', () => {
    const template = buildGroupListTemplate({
      entries: [
        { groupId: 'pizza', relayUrl: 'wss://groups.example.com', name: 'Pizza' },
        { groupId: 'pizza', relayUrl: 'wss://groups.example.com' },
        { groupId: 'tea', relayUrl: 'wss://other.example.com' },
      ],
      createdAt: 50,
    });
    expect(template.kind).toBe(NIP29_GROUP_LIST_KIND);
    expect(template.tags).toContainEqual(['group', 'pizza', relay, 'Pizza']);
    expect(template.tags).toContainEqual(['r', relay]);
    const parsed = parseGroupList({ ...template, pubkey: other });
    expect(parsed?.entries).toEqual([
      { groupId: 'pizza', relayUrl: relay, name: 'Pizza' },
      { groupId: 'tea', relayUrl: 'wss://other.example.com/' },
    ]);
    expect(parsed?.relays).toEqual([relay, 'wss://other.example.com/']);
    const bad = parseGroupList({
      kind: 10009, created_at: 1, content: '',
      tags: [['group', 'pizza', 'wss://relay.bchnostr.com'], ['group', 'ok', 'wss://groups.example.com']],
    });
    expect(bad?.entries).toEqual([{ groupId: 'ok', relayUrl: relay }]);
    expect(() => buildGroupListTemplate({ entries: [{ groupId: 'x', relayUrl: 'ws://bad' }] })).toThrow();
  });

  it('parses naddr group references with invite suffix and rejects wrong kinds/blocked relays', () => {
    const ref = buildGroupReference({
      groupId: 'pizza', relaySelfPubkey: relaySelf, relayUrl: 'wss://groups.example.com', invite: 'code-1',
    });
    expect(ref.startsWith('naddr1')).toBe(true);
    expect(ref).toContain('?invite=code-1');
    const parsed = parseGroupReference(ref);
    expect(parsed).toMatchObject({
      groupId: 'pizza',
      relayUrl: relay,
      relaySelfPubkey: relaySelf,
      invite: 'code-1',
    });
    const base = ref.split('?')[0];
    expect(parseGroupReference(base)).toMatchObject({ groupId: 'pizza', relayUrl: relay });
    expect(parseGroupReference('naddr1broken')).toBeNull();
    expect(parseGroupReference(`${base}?invite=bad+space`)).toBeNull();
    expect(() => buildGroupReference({
      groupId: 'pizza', relaySelfPubkey: relaySelf, relayUrl: 'wss://relay.bchnostr.com',
    })).toThrow();
  });

  it('detects admin/friend kind 10009 entries pointing to a different relay', () => {
    const adminList = buildGroupListTemplate({
      entries: [{ groupId: 'pizza', relayUrl: 'wss://new.example.com', name: 'Pizza' }], createdAt: 100,
    });
    const friendList = buildGroupListTemplate({
      entries: [
        { groupId: 'pizza', relayUrl: 'wss://new.example.com' },
        { groupId: 'other', relayUrl: 'wss://elsewhere.example.com' },
      ],
      createdAt: 200,
    });
    const sameList = buildGroupListTemplate({
      entries: [{ groupId: 'pizza', relayUrl: relay }], createdAt: 300,
    });
    const unknownList = buildGroupListTemplate({
      entries: [{ groupId: 'pizza', relayUrl: 'wss://unknown.example.com' }],
      createdAt: 400,
    });
    const warnings = detectGroupMigrationWarnings({
      groupId: 'pizza',
      currentRelayUrl: relay,
      sources: [
        { event: adminList, pubkey: relaySelf, role: 'admin' },
        { event: friendList, pubkey: other, role: 'friend' },
        { event: sameList, pubkey: hex('c'), role: 'friend' },
        { event: unknownList, pubkey: hex('e'), role: 'unknown' },
        { event: { kind: 1, tags: [], content: '', created_at: 1 }, pubkey: hex('d'), role: 'friend' },
      ],
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      groupId: 'pizza',
      currentRelayUrl: relay,
      newRelayUrl: 'wss://new.example.com/',
    });
    expect(warnings[0].sources.map((s) => s.role)).toEqual(['admin', 'friend']);
    expect(warnings[0].message).toContain('moved or been forked');
  });

  it('merges a group list relay migration entry while preserving other entries', () => {
    const entries = [
      { groupId: 'pizza', relayUrl: relay, name: 'Pizza' },
      { groupId: 'tea', relayUrl: 'wss://other.example.com/' },
    ];
    const migrated = mergeGroupListEntryForRelay(entries, {
      groupId: 'pizza',
      relayUrl: 'wss://new.example.com',
    });
    expect(migrated).toEqual([
      { groupId: 'tea', relayUrl: 'wss://other.example.com/' },
      { groupId: 'pizza', relayUrl: 'wss://new.example.com/', name: 'Pizza' },
    ]);
    expect(() => mergeGroupListEntryForRelay(entries, {
      groupId: 'pizza',
      relayUrl: 'wss://relay.bchnostr.com',
    })).toThrow();
  });
});

describe('NIP-29 builder limits and template tag validation', () => {
  it('aligns group-list and pin builder limits with the 256 tag cap', () => {
    const manyGroups = Array.from({ length: MAX_NIP29_GROUP_LIST_ENTRIES + 1 }, (_, i) => ({
      groupId: `g${i}`,
      relayUrl: relay,
    }));
    expect(() => buildGroupListTemplate({ entries: manyGroups })).toThrow();
    const uniqueRelayGroups = Array.from({ length: MAX_NIP29_GROUP_LIST_ENTRIES }, (_, i) => ({
      groupId: `g${i}`,
      relayUrl: `wss://relay${i}.example.com`,
    }));
    expect(() => buildGroupListTemplate({ entries: uniqueRelayGroups })).toThrow(/tag/i);
    const pins = Array.from({ length: MAX_NIP29_PINS + 1 }, () => ({ type: 'e' as const, value: hex('a') }));
    expect(() => buildGroupPinsTemplate({ groupId: 'g', refs: pins })).toThrow();
    expect(buildGroupPinsTemplate({
      groupId: 'g',
      refs: Array.from({ length: MAX_NIP29_PINS }, () => ({ type: 'e' as const, value: hex('a') })),
    }).tags).toHaveLength(MAX_NIP29_PINS + 1);
  });
});

describe('NIP-29 memory bounds and persistence helpers', () => {
  it('caps pending meta queues by count and bytes and estimates event size', () => {
    const queue = createNip29PendingQueue<string>();
    expect(enqueueNip29PendingEvent(queue, 'a', 4, 2, 10)).toBe(true);
    expect(enqueueNip29PendingEvent(queue, 'b', 5, 2, 10)).toBe(true);
    expect(enqueueNip29PendingEvent(queue, 'c', 2, 2, 10)).toBe(false);
    expect(queue.dropped).toBe(1);
    expect(queue.items).toEqual(['a', 'b']);
    expect(queue.bytes).toBe(9);
    expect(drainNip29PendingQueue(queue)).toEqual(['a', 'b']);
    expect(queue.items).toEqual([]);
    expect(queue.bytes).toBe(0);

    const byteQueue = createNip29PendingQueue<string>();
    expect(enqueueNip29PendingEvent(byteQueue, 'a', 6, 10, 10)).toBe(true);
    expect(enqueueNip29PendingEvent(byteQueue, 'b', 5, 10, 10)).toBe(false);
    expect(byteQueue.dropped).toBe(1);
    expect(estimateNip29EventBytes({ kind: 39000, tags: [['d', 'g']] })).toBeGreaterThan(0);
  });

  it('caps distinct stored groups and drops the oldest one when full', () => {
    const base = { kind: 39000 as const, createdAt: 1, children: [], private: false, restricted: false, hidden: false, closed: false, livekit: false, supportedKinds: null, name: 'g', groupId: 'a' };
    let record: Record<string, typeof base> = {};
    record = upsertBoundedGroupRecord(record, { ...base, groupId: 'old', createdAt: 1 }, 2);
    record = upsertBoundedGroupRecord(record, { ...base, groupId: 'mid', createdAt: 2 }, 2);
    record = upsertBoundedGroupRecord(record, { ...base, groupId: 'new', createdAt: 3 }, 2);
    expect(Object.keys(record).sort()).toEqual(['mid', 'new']);
    record = upsertBoundedGroupRecord(record, { ...base, groupId: 'new', createdAt: 1 }, 2);
    expect(record.new.createdAt).toBe(3);
  });

  it('persists bounded admin caches and replaces removed admins per relay/group', () => {
    const adminA = hex('a');
    const adminB = hex('b');
    let records: CachedGroupAdmins[] = [];
    records = upsertGroupAdminCache(records, {
      relayUrl: 'WSS://Groups.Example.com:443',
      groupId: 'pizza',
      admins: [adminA, adminB, adminA],
      updatedAt: 100,
    });
    expect(records).toEqual([{
      relayUrl: relay,
      groupId: 'pizza',
      admins: [adminA, adminB],
      updatedAt: 100,
    }]);
    const serialized = serializeGroupAdminCache(records);
    expect(parseGroupAdminCache(serialized)).toEqual(records);
    expect(parseGroupAdminCache('{broken')).toEqual([]);

    records = upsertGroupAdminCache(records, {
      relayUrl: relay,
      groupId: 'pizza',
      admins: [adminB],
      updatedAt: 200,
    });
    expect(cachedAdminPubkeys(records, { relayUrl: relay, groupId: 'pizza' })).toEqual([adminB]);
    expect(cachedAdminPubkeys(records, { relayUrl: relay })).toEqual([adminB]);
    expect(cachedAdminsForGroup(records, 'pizza', relay)).toEqual([adminB]);
    expect(cachedGroupIds(records, { relayUrl: relay })).toEqual(['pizza']);

    records = upsertGroupAdminCache(records, {
      relayUrl: relay,
      groupId: 'pizza',
      admins: [],
      updatedAt: 300,
    });
    expect(cachedAdminPubkeys(records)).toEqual([]);
    expect(cachedGroupIds(records)).toEqual([]);

    const manyGroups = Array.from({ length: MAX_NIP29_CACHED_ADMIN_GROUPS + 20 }, (_, i) => ({
      relayUrl: relay,
      groupId: `g${i}`,
      admins: [adminA],
      updatedAt: i,
    }));
    const pruned = parseGroupAdminCache(JSON.stringify(manyGroups));
    expect(pruned.length).toBeLessThanOrEqual(MAX_NIP29_CACHED_ADMIN_GROUPS);
    expect(serializeGroupAdminCache(pruned).length).toBeLessThanOrEqual(MAX_NIP29_CACHED_ADMIN_CACHE_BYTES);
  });

  it('parses configured outbox relays plus blocklisted/fallback handling', () => {
    const config = {
      relayMetadata: {
        relays: [
          { url: 'WSS://Relay.Example.com:443', read: true },
          { url: 'wss://nos.lol' },
          { url: 'wss://relay.bchnostr.com' },
          { url: 'ws://insecure.example.com', read: true },
          { url: 'wss://writeonly.example.com', read: false },
          { url: 'wss://relay.example.com/', read: true },
        ],
      },
    };
    expect(collectNip29OutboxRelays(config)).toEqual(['wss://relay.example.com/', 'wss://nos.lol/']);
    expect(collectNip29OutboxRelays('{broken')).toEqual(NIP29_DEFAULT_OUTBOX_RELAYS);
    expect(collectNip29OutboxRelays({ relayMetadata: { relays: [] } })).toEqual([]);
    expect(collectNip29OutboxRelays({
      relayMetadata: { relays: [{ url: 'wss://nos.lol', read: false }, { url: 'wss://relay.primal.net', read: false }] },
    })).toEqual([]);
    expect(collectNip29OutboxRelays({})).toEqual(NIP29_DEFAULT_OUTBOX_RELAYS);
  });

  it('scopes cached admin lookups to the requested relay without cross-relay fallback', () => {
    const records: CachedGroupAdmins[] = [{
      relayUrl: 'wss://other.example.com/',
      groupId: 'pizza',
      admins: [hex('a')],
      updatedAt: 100,
      id: hex('1'),
    }];
    expect(cachedAdminsForGroup(records, 'pizza', relay)).toEqual([]);
    expect(cachedAdminsForGroup(records, 'pizza', 'not-a-relay')).toEqual([]);
    expect(cachedAdminsForGroup(records, 'pizza', 'wss://other.example.com')).toEqual([hex('a')]);
    expect(cachedAdminsForGroup(records, 'pizza')).toEqual([hex('a')]);
  });

  it('orders migration authors self, friends, relay admins before slicing', () => {
    const self = hex('f');
    const friendA = hex('c');
    const friendB = hex('b');
    const adminA = hex('a');
    const adminB = hex('d');
    expect(orderNip29MigrationAuthors({
      selfPubkey: self,
      friendPubkeys: [friendA, friendB, friendA],
      relayAdminPubkeys: [adminB, adminA],
    })).toEqual([self, friendB, friendA, adminA, adminB]);
    expect(orderNip29MigrationAuthors({
      selfPubkey: self,
      friendPubkeys: [friendA, friendB],
      relayAdminPubkeys: [adminA, adminB],
      maxAuthors: 3,
    })).toEqual([self, friendB, friendA]);
    expect(MAX_NIP29_MIGRATION_AUTHORS).toBe(150);
  });

  it('rejects prototype-reserved group ids and uses safe own-property maps', () => {
    for (const id of ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'prototype']) {
      expect(isValidNip29GroupId(id)).toBe(false);
      expect(parseGroupMetadata({ kind: 39000, created_at: 1, content: '', tags: [['d', id]] })).toBeNull();
      expect(parseGroupModerationEvent({ kind: 9001, created_at: 1, content: '', tags: [['h', id], ['p', other]] })).toBeNull();
      expect(() => buildGroupMessageTemplate({ groupId: id, content: 'hi' })).toThrow();
      expect(() => buildGroupListTemplate({ entries: [{ groupId: id, relayUrl: relay }] })).toThrow();
    }
    const base = { kind: 39000 as const, createdAt: 1, children: [], private: false, restricted: false, hidden: false, closed: false, livekit: false, supportedKinds: null, name: 'x' };
    const next = upsertBoundedGroupRecord({}, { ...base, groupId: '__proto__' });
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype);
    expect(isOwnRecordKey(next, '__proto__')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
    expect(buildGroupListTemplate({
      entries: [{ groupId: 'ok', relayUrl: relay }],
    }).tags).toContainEqual(['group', 'ok', relay]);
  });

  it('breaks replaceable ties by lowest id for admin cache, group records and list events', () => {
    const idLow = hex('1');
    const idHigh = hex('f');
    expect(isNewerNip01Replaceable(500, idLow, 500, idHigh)).toBe(false);
    expect(isNewerNip01Replaceable(500, idHigh, 500, idLow)).toBe(true);
    expect(isNewerNip01Replaceable(500, idLow, 501, idHigh)).toBe(true);

    let records = upsertGroupAdminCache([], {
      relayUrl: relay,
      groupId: 'pizza',
      admins: [hex('a')],
      updatedAt: 500,
      id: idHigh,
    });
    records = upsertGroupAdminCache(records, {
      relayUrl: relay,
      groupId: 'pizza',
      admins: [hex('b')],
      updatedAt: 500,
      id: idLow,
    });
    expect(records[0]).toMatchObject({ id: idLow, admins: [hex('b')] });
    records = upsertGroupAdminCache(records, {
      relayUrl: relay,
      groupId: 'pizza',
      admins: [hex('c')],
      updatedAt: 500,
      id: hex('2'),
    });
    expect(records[0]).toMatchObject({ id: idLow, admins: [hex('b')] });
    const parsedTie = parseGroupAdminCache(JSON.stringify([
      { relayUrl: relay, groupId: 'pizza', admins: [hex('d')], updatedAt: 700, id: idHigh },
      { relayUrl: relay, groupId: 'pizza', admins: [hex('e')], updatedAt: 700, id: idLow },
    ]));
    expect(parsedTie[0]).toMatchObject({ id: idLow, admins: [hex('e')] });

    const base = { kind: 39000 as const, createdAt: 10, children: [], private: false, restricted: false, hidden: false, closed: false, livekit: false, supportedKinds: null, name: 'x', groupId: 'g' };
    const groupTie = upsertBoundedGroupRecord(
      upsertBoundedGroupRecord({}, { ...base, id: idHigh }, 2),
      { ...base, id: idLow },
      2,
    );
    expect(groupTie.g.id).toBe(idLow);

    const listEvent = (pubkey: string, createdAt: number, id: string): Event => ({
      kind: 10009,
      pubkey,
      created_at: createdAt,
      tags: [['group', 'pizza', relay]],
      content: '',
      id,
      sig: 'f'.repeat(128),
    });
    let listMap = upsertBoundedListEvent({}, listEvent(hex('a'), 1, idHigh), 2);
    listMap = upsertBoundedListEvent(listMap, listEvent(hex('a'), 1, idLow), 2);
    expect(listMap[hex('a')].id).toBe(idLow);
    listMap = upsertBoundedListEvent(listMap, listEvent(hex('b'), 2, hex('2')), 2);
    listMap = upsertBoundedListEvent(listMap, listEvent(hex('c'), 3, hex('3')), 2);
    expect(Object.keys(listMap).sort()).toEqual([hex('b'), hex('c')]);
  });

  it('bounds list event maps, group stream maps and connection event counts', () => {
    expect(canProcessNip29Event(0)).toBe(true);
    expect(canProcessNip29Event(MAX_NIP29_EVENTS_PER_CONNECTION - 1)).toBe(true);
    expect(canProcessNip29Event(MAX_NIP29_EVENTS_PER_CONNECTION)).toBe(false);
    expect(canProcessNip29Event(0, 1)).toBe(true);
    expect(canProcessNip29Event(1, 1)).toBe(false);
    expect(MAX_NIP29_LIST_EVENTS).toBe(200);

    let streams: Record<string, string[]> = {};
    for (let i = 0; i < MAX_NIP29_GROUP_STREAM_GROUPS + 1; i += 1) {
      streams = prepareBoundedGroupMap(streams, `g${i}`);
      streams = { ...streams, [`g${i}`]: [`message-${i}`] };
    }
    expect(Object.keys(streams)).toHaveLength(MAX_NIP29_GROUP_STREAM_GROUPS);
    expect(isOwnRecordKey(streams, 'g0')).toBe(false);
    expect(isOwnRecordKey(streams, `g${MAX_NIP29_GROUP_STREAM_GROUPS}`)).toBe(true);
    const existing = prepareBoundedGroupMap(streams, `g${MAX_NIP29_GROUP_STREAM_GROUPS}`);
    expect(existing).toBe(streams);
  });

  it('checks naddr relay-self mismatch and auth retry conditions', () => {
    expect(isNip29RelaySelfMismatch(null, hex('a'))).toBe(false);
    expect(isNip29RelaySelfMismatch(hex('a'), null)).toBe(false);
    expect(isNip29RelaySelfMismatch(hex('a'), hex('A'))).toBe(false);
    expect(isNip29RelaySelfMismatch(hex('a'), hex('b'))).toBe(true);
    expect(isNip29RelaySelfMismatch('bad', hex('a'))).toBe(false);

    expect(isNip29AuthRetryable('restricted: only members', false)).toBe(false);
    expect(isNip29AuthRetryable('restricted: only members', true)).toBe(true);
    expect(isNip29AuthRetryable('auth-required: authenticate', false)).toBe(true);
    expect(isNip29AuthRetryable('duplicate: already a member', false)).toBe(false);
  });
});

describe('NIP-29 relay OK error classification', () => {
  it('surfaces duplicate, pending, closed, payment, auth and restricted errors', () => {
    expect(classifyRelayOkError('duplicate: already a member')).toBe('duplicate');
    expect(classifyRelayOkError('Your request is pending review')).toBe('pending');
    expect(classifyRelayOkError('group is closed')).toBe('closed');
    expect(classifyRelayOkError('payment required: 1000 sats')).toBe('payment');
    expect(classifyRelayOkError('auth-required: authenticate')).toBe('auth');
    expect(classifyRelayOkError('restricted: only members')).toBe('restricted');
    expect(classifyRelayOkError('something odd')).toBe('other');
  });
});

it('signed event sanity check is a real event shape', () => {
  const sk = generateSecretKey();
  const event: Event = finalizeEvent({ kind: 9, created_at: 1, tags: [['h', 'g']], content: 'ok' }, sk);
  expect(validateNip29SignedEvent(event)).toBe(true);
});
