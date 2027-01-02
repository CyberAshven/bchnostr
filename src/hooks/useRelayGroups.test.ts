import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { finalizeEvent, generateSecretKey, type Event } from 'nostr-tools';
import {
  NIP29_ADMIN_CACHE_STORAGE_KEY,
  NIP29_CHAT_KIND,
  NIP29_GROUP_METADATA_KIND,
  parseGroupAdminCache,
} from '../lib/nip29';
import type { GroupPublishResult } from './useRelayGroups';

const { mockFetchRelayInfo, mockAnswerRelayAuth } = vi.hoisted(() => ({
  mockFetchRelayInfo: vi.fn(),
  mockAnswerRelayAuth: vi.fn(),
}));

vi.mock('../lib/nip11', () => ({ fetchRelayInfo: mockFetchRelayInfo }));
vi.mock('../lib/relayAuth', () => ({ answerRelayAuth: mockAnswerRelayAuth }));

import { useRelayGroups } from './useRelayGroups';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code: 1000 });
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  messages(): unknown[][] {
    return this.sent.map((raw) => JSON.parse(raw) as unknown[]);
  }
}

const USER_SECRET = generateSecretKey();
const USER = finalizeEvent({ kind: 0, created_at: 0, tags: [], content: '' }, USER_SECRET).pubkey;
const RELAY_SECRET = generateSecretKey();
const RELAY_PUBKEY = finalizeEvent({ kind: 0, created_at: 0, tags: [], content: '' }, RELAY_SECRET).pubkey;
const OTHER_SECRET = generateSecretKey();
const ADMIN_A_SECRET = generateSecretKey();
const ADMIN_A = finalizeEvent({ kind: 0, created_at: 0, tags: [], content: '' }, ADMIN_A_SECRET).pubkey;
const ADMIN_B_SECRET = generateSecretKey();
const ADMIN_B = finalizeEvent({ kind: 0, created_at: 0, tags: [], content: '' }, ADMIN_B_SECRET).pubkey;

const PINNED_URL = 'wss://groups.example.com/';

function getPinnedSocket(): FakeWebSocket {
  const socket = FakeWebSocket.instances.find((instance) => instance.url === PINNED_URL);
  if (!socket) throw new Error('Pinned relay socket not created');
  return socket;
}

function signed(secret: Uint8Array, kind: number, tags: string[][], content = '', createdAt = 1_700_000_000): Event {
  return finalizeEvent({ kind, created_at: createdAt, tags, content }, secret);
}

function findSubId(ws: FakeWebSocket, kind: number): string {
  for (const message of ws.messages()) {
    if (message[0] !== 'REQ' || typeof message[1] !== 'string') continue;
    for (const filter of message.slice(2)) {
      if (filter && typeof filter === 'object' && Array.isArray((filter as { kinds?: unknown }).kinds)
        && (filter as { kinds: unknown[] }).kinds.includes(kind)) {
        return message[1];
      }
    }
  }
  throw new Error(`No REQ found for kind ${kind}`);
}

function findGroupSubId(ws: FakeWebSocket, groupId: string): string {
  for (const message of [...ws.messages()].reverse()) {
    if (message[0] !== 'REQ' || typeof message[1] !== 'string') continue;
    for (const filter of message.slice(2)) {
      if (!filter || typeof filter !== 'object') continue;
      const hValues = (filter as Record<string, unknown>)['#h'];
      if (Array.isArray(hValues) && (hValues as unknown[]).includes(groupId)) {
        return message[1];
      }
    }
  }
  throw new Error(`No group REQ found for ${groupId}`);
}

beforeEach(() => {
  localStorage.clear();
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  mockFetchRelayInfo.mockReset();
  mockFetchRelayInfo.mockResolvedValue({ self: RELAY_PUBKEY });
  mockAnswerRelayAuth.mockReset();
  mockAnswerRelayAuth.mockResolvedValue(true);
  (window as unknown as { nostr: unknown }).nostr = {
    getPublicKey: async () => USER,
    signEvent: async (event: { kind: number; created_at: number; tags: string[][]; content: string }) =>
      finalizeEvent({ kind: event.kind, created_at: event.created_at, tags: event.tags, content: event.content }, USER_SECRET),
  };
});

afterEach(() => {
  delete (window as unknown as { nostr?: unknown }).nostr;
  vi.unstubAllGlobals();
});

describe('useRelayGroups pinned relay client', () => {
  it('uses one normalized relay, trusts 39000 only from NIP-11 self, and verifies chat signatures', async () => {
    const { result, unmount } = renderHook(() => useRelayGroups({
      relay: 'WSS://Groups.Example.com:443',
      userPubkey: USER,
    }));
    await waitFor(() => expect(FakeWebSocket.instances.some((instance) => instance.url === PINNED_URL)).toBe(true));
    const ws = getPinnedSocket();
    expect(ws.url).toBe(PINNED_URL);
    act(() => ws.open());
    await waitFor(() => expect(result.current.connection).toBe('connected'));
    await waitFor(() => expect(result.current.relaySelfPubkey).toBe(RELAY_PUBKEY));

    const metaId = findSubId(ws, NIP29_GROUP_METADATA_KIND);
    expect(ws.messages().some((m) => {
      if (m[0] !== 'REQ') return false;
      return m.slice(2).some((filter) => (filter as { kinds?: number[] }).kinds?.includes(10009));
    })).toBe(true);

    const wrongMeta = signed(OTHER_SECRET, 39000, [['d', 'pizza'], ['name', 'Fake']]);
    act(() => ws.receive(['EVENT', metaId, wrongMeta]));
    expect(result.current.groups).toHaveLength(0);

    const realMeta = signed(RELAY_SECRET, 39000, [['d', 'pizza'], ['name', 'Pizza']]);
    act(() => ws.receive(['EVENT', metaId, realMeta]));
    await waitFor(() => expect(result.current.groups).toHaveLength(1));
    expect(result.current.groups[0]).toMatchObject({ groupId: 'pizza', name: 'Pizza' });

    act(() => result.current.selectGroup('pizza'));
    await waitFor(() => expect(result.current.connection).toBe('connected'));
    const groupSubId = findGroupSubId(ws, 'pizza');
    const message = signed(OTHER_SECRET, NIP29_CHAT_KIND, [['h', 'pizza']], 'hello group');
    act(() => ws.receive(['EVENT', groupSubId, message]));
    await waitFor(() => expect(result.current.selectedGroup.messages).toHaveLength(1));

    const badSignature = { ...signed(OTHER_SECRET, NIP29_CHAT_KIND, [['h', 'pizza']], 'tampered') };
    badSignature.content = 'changed';
    act(() => ws.receive(['EVENT', groupSubId, badSignature]));
    expect(result.current.selectedGroup.messages).toHaveLength(1);
    unmount();
  });

  it('answers NIP-42 AUTH, resends subscriptions, signs messages with h + previous refs and surfaces OK errors', async () => {
    const { result, unmount } = renderHook(() => useRelayGroups({ relay: 'wss://groups.example.com', userPubkey: USER }));
    await waitFor(() => expect(FakeWebSocket.instances.some((instance) => instance.url === PINNED_URL)).toBe(true));
    const ws = getPinnedSocket();
    act(() => ws.open());
    await waitFor(() => expect(result.current.relaySelfPubkey).toBe(RELAY_PUBKEY));
    const metaId = findSubId(ws, NIP29_GROUP_METADATA_KIND);
    act(() => ws.receive(['EVENT', metaId, signed(RELAY_SECRET, 39000, [['d', 'pizza'], ['name', 'Pizza']])]));
    await waitFor(() => expect(result.current.groups).toHaveLength(1));
    act(() => result.current.selectGroup('pizza'));
    const groupSubId = findGroupSubId(ws, 'pizza');
    act(() => ws.receive([
      'EVENT',
      groupSubId,
      signed(OTHER_SECRET, NIP29_CHAT_KIND, [['h', 'pizza']], 'earlier'),
    ]));
    await waitFor(() => expect(result.current.selectedGroup.messages).toHaveLength(1));

    const reqCountBeforeAuth = ws.messages().filter((m) => m[0] === 'REQ').length;
    act(() => ws.receive(['AUTH', 'challenge-1']));
    await waitFor(() => expect(mockAnswerRelayAuth).toHaveBeenCalledWith(ws, 'wss://groups.example.com/', 'challenge-1'));
    await waitFor(() => expect(ws.messages().filter((m) => m[0] === 'REQ').length).toBeGreaterThan(reqCountBeforeAuth));

    let pending: Promise<GroupPublishResult> | null = null;
    act(() => {
      pending = result.current.sendMessage('pizza', 'hello');
    });
    await waitFor(() => expect(ws.messages().some((m) => m[0] === 'EVENT')).toBe(true));
    const eventMessage = [...ws.messages()].reverse().find((m) => m[0] === 'EVENT');
    const event = eventMessage?.[1] as Event;
    expect(event.kind).toBe(NIP29_CHAT_KIND);
    expect(event.pubkey).toBe(USER);
    expect(event.tags).toContainEqual(['h', 'pizza']);
    const previousTag = event.tags.find((tag) => tag[0] === 'previous');
    expect(previousTag?.[1]).toBe(result.current.selectedGroup.messages[0].id.slice(0, 8));

    act(() => ws.receive(['OK', event.id, true, 'accepted']));
    const accepted = await pending!;
    expect(accepted.accepted).toBe(true);

    act(() => {
      pending = result.current.sendMessage('pizza', 'second');
    });
    await waitFor(() => {
      const events = ws.messages().filter((m) => m[0] === 'EVENT');
      expect(events.length).toBe(2);
    });
    const secondEvent = [...ws.messages()].reverse().find((m) => m[0] === 'EVENT')?.[1] as Event;
    act(() => ws.receive(['OK', secondEvent.id, false, 'duplicate: already a member']));
    const rejected = await pending!;
    expect(rejected).toMatchObject({ accepted: false, errorKind: 'duplicate' });
    expect(rejected.message).toBe('duplicate: already a member');
    unmount();
  });

  it('does not retry ordinary restricted OK errors but retries while an AUTH challenge is pending', async () => {
    const { result, unmount } = renderHook(() => useRelayGroups({ relay: 'wss://groups.example.com', userPubkey: USER }));
    await waitFor(() => expect(FakeWebSocket.instances.some((instance) => instance.url === PINNED_URL)).toBe(true));
    const ws = getPinnedSocket();
    act(() => ws.open());
    await waitFor(() => expect(result.current.relaySelfPubkey).toBe(RELAY_PUBKEY));

    const reqBefore = ws.messages().filter((m) => m[0] === 'REQ').length;
    act(() => ws.receive(['AUTH', 'challenge-auth']));
    await waitFor(() => expect(ws.messages().filter((m) => m[0] === 'REQ').length).toBeGreaterThan(reqBefore));

    let pending: Promise<GroupPublishResult> | null = null;
    act(() => {
      pending = result.current.sendMessage('pizza', 'first');
    });
    await waitFor(() => expect(ws.messages().filter((m) => m[0] === 'EVENT')).toHaveLength(1));
    const firstEvent = ws.messages().find((m) => m[0] === 'EVENT')?.[1] as Event;
    act(() => ws.receive(['OK', firstEvent.id, false, 'restricted: only members']));
    const restricted = await pending!;
    expect(restricted).toMatchObject({ accepted: false, errorKind: 'restricted' });
    await act(async () => { await Promise.resolve(); });
    expect(ws.messages().filter((m) => m[0] === 'EVENT')).toHaveLength(1);

    let resolveAuth: ((ok: boolean) => void) | null = null;
    mockAnswerRelayAuth.mockImplementation(() => new Promise<boolean>((resolve) => { resolveAuth = resolve; }));
    act(() => ws.receive(['AUTH', 'challenge-pending']));
    await waitFor(() => expect(resolveAuth).not.toBeNull());
    act(() => {
      pending = result.current.sendMessage('pizza', 'second');
    });
    await waitFor(() => expect(ws.messages().filter((m) => m[0] === 'EVENT')).toHaveLength(2));
    const secondEvent = [...ws.messages()].reverse().find((m) => m[0] === 'EVENT')?.[1] as Event;
    act(() => ws.receive(['OK', secondEvent.id, false, 'restricted: only members']));
    expect(ws.messages().filter((m) => m[0] === 'EVENT')).toHaveLength(2);
    act(() => resolveAuth?.(true));
    await waitFor(() => expect(ws.messages().filter((m) => m[0] === 'EVENT')).toHaveLength(3));
    act(() => ws.receive(['OK', secondEvent.id, true, 'accepted']));
    const retried = await pending!;
    expect(retried.accepted).toBe(true);
    unmount();
  });

  it('disables writes when the naddr expected relay self pubkey does not match NIP-11', async () => {
    const { result, unmount } = renderHook(() => useRelayGroups({
      relay: 'wss://groups.example.com',
      userPubkey: USER,
      expectedRelaySelfPubkey: 'f'.repeat(64),
    }));
    await waitFor(() => expect(FakeWebSocket.instances.some((instance) => instance.url === PINNED_URL)).toBe(true));
    const ws = getPinnedSocket();
    act(() => ws.open());
    await waitFor(() => expect(result.current.relaySelfPubkey).toBe(RELAY_PUBKEY));
    expect(result.current.relaySelfMismatch).toBe(true);
    const rejected = await result.current.sendMessage('pizza', 'blocked');
    expect(rejected).toMatchObject({ accepted: false, errorKind: 'invalid' });
    expect(rejected.message).toMatch(/self pubkey/i);
    expect(ws.messages().some((m) => m[0] === 'EVENT')).toBe(false);
    unmount();
  });

  it('restores cached admins, removes dropped admins from newest 39001, and checks outbox 10009 while pinned relay is offline', async () => {
    localStorage.setItem(NIP29_ADMIN_CACHE_STORAGE_KEY, JSON.stringify([{
      relayUrl: PINNED_URL,
      groupId: 'pizza',
      admins: [ADMIN_A],
      updatedAt: 100,
    }]));
    localStorage.setItem('nostr:app-config', JSON.stringify({
      relayMetadata: { relays: [{ url: 'wss://outbox.example.com', read: true }] },
    }));
    const { result, unmount } = renderHook(() => useRelayGroups({ relay: 'wss://groups.example.com', userPubkey: USER }));
    await waitFor(() => expect(FakeWebSocket.instances.some((instance) => instance.url === PINNED_URL)).toBe(true));
    await waitFor(() => expect(FakeWebSocket.instances.some((instance) => instance.url === 'wss://outbox.example.com/')).toBe(true));

    const pinned = getPinnedSocket();
    const outbox = FakeWebSocket.instances.find((instance) => instance.url === 'wss://outbox.example.com/')!;
    act(() => outbox.open());
    await waitFor(() => expect(outbox.messages().some((m) => m[0] === 'REQ')).toBe(true));
    const outboxReq = outbox.messages().find((m) => m[0] === 'REQ')!;
    const outboxFilter = outboxReq[2] as { kinds: number[]; authors: string[] };
    expect(outboxFilter.kinds).toEqual([10009]);
    expect(outboxFilter.authors.slice(0, 2)).toEqual([USER, ADMIN_A]);
    const outboxSubId = outboxReq[1] as string;
    const selfList = signed(USER_SECRET, 10009, [
      ['group', 'tea', PINNED_URL, 'Tea'],
      ['group', 'pizza', 'wss://new.example.com/', 'Pizza'],
    ], '', 1_700_000_001);
    act(() => outbox.receive(['EVENT', outboxSubId, selfList]));
    await waitFor(() => expect(result.current.myGroups).toHaveLength(2));
    expect(result.current.myGroups).toContainEqual({
      groupId: 'tea',
      relayUrl: PINNED_URL,
      name: 'Tea',
    });

    const movedList = signed(ADMIN_A_SECRET, 10009, [['group', 'pizza', 'wss://new.example.com/', 'Pizza']]);
    act(() => outbox.receive(['EVENT', outboxSubId, movedList]));
    await waitFor(() => expect(result.current.migrationWarnings).toHaveLength(1));
    expect(result.current.migrationWarnings[0]).toMatchObject({
      groupId: 'pizza',
      newRelayUrl: 'wss://new.example.com/',
      currentRelayUrl: PINNED_URL,
    });
    expect(result.current.connection).not.toBe('connected');

    act(() => pinned.open());
    await waitFor(() => expect(result.current.relaySelfPubkey).toBe(RELAY_PUBKEY));
    await waitFor(() => expect(pinned.messages().some((m) => {
      if (m[0] !== 'REQ') return false;
      return m.slice(2).some((filter) => (filter as { kinds?: number[] }).kinds?.includes(10009));
    })).toBe(true));

    const metaSubId = findSubId(pinned, NIP29_GROUP_METADATA_KIND);
    const adminEventA = signed(RELAY_SECRET, 39001, [['d', 'pizza'], ['p', ADMIN_A]], '', 1000);
    act(() => pinned.receive(['EVENT', metaSubId, adminEventA]));
    await waitFor(() => {
      const cache = parseGroupAdminCache(localStorage.getItem(NIP29_ADMIN_CACHE_STORAGE_KEY));
      const record = cache.find((item) => item.groupId === 'pizza');
      expect(record?.admins).toEqual([ADMIN_A]);
      expect(record?.id).toBe(adminEventA.id);
    });
    const adminEventB = signed(RELAY_SECRET, 39001, [['d', 'pizza'], ['p', ADMIN_B]], '', 1001);
    act(() => pinned.receive(['EVENT', metaSubId, adminEventB]));
    await waitFor(() => {
      const cache = parseGroupAdminCache(localStorage.getItem(NIP29_ADMIN_CACHE_STORAGE_KEY));
      const record = cache.find((item) => item.groupId === 'pizza');
      expect(record?.admins).toEqual([ADMIN_B]);
      expect(record?.id).toBe(adminEventB.id);
    });
    await waitFor(() => {
      const migrationReq = [...pinned.messages()].reverse().find((m) => {
        if (m[0] !== 'REQ') return false;
        return m.slice(2).some((filter) => (filter as { kinds?: number[] }).kinds?.includes(10009));
      });
      const filter = migrationReq?.[2] as { authors?: string[] } | undefined;
      expect(filter?.authors).toContain(ADMIN_B);
      expect(filter?.authors).not.toContain(ADMIN_A);
    });
    unmount();
  });

  it('ignores prototype-reserved selected group ids without throwing', async () => {
    const { result, unmount } = renderHook(() => useRelayGroups({
      relay: 'wss://groups.example.com',
      userPubkey: USER,
      selectedGroupId: '__proto__',
    }));
    await waitFor(() => expect(FakeWebSocket.instances.some((instance) => instance.url === PINNED_URL)).toBe(true));
    expect(result.current.selectedGroupId).toBeNull();
    expect(result.current.selectedGroup.metadata).toBeUndefined();
    const ws = getPinnedSocket();
    act(() => ws.open());
    await waitFor(() => expect(result.current.relaySelfPubkey).toBe(RELAY_PUBKEY));
    expect(result.current.selectedGroup.messages).toEqual([]);
    unmount();
  });
});
