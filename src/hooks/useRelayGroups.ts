// Pinned single-relay NIP-29 client.
//
// Every group REQ and EVENT goes over one normalized wss:// socket allowed by
// relayPolicy. Relay-authored metadata (39000-39005) is accepted only from the
// NIP-11 `self` pubkey. This hook intentionally does not use useNostrQuery,
// useNostrPublish, the local event store or the shared query cache.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getEventHash,
  verifyEvent,
  type Event,
  type Filter,
  type UnsignedEvent,
} from 'nostr-tools';
import { answerRelayAuth } from '../lib/relayAuth';
import { fetchRelayInfo } from '../lib/nip11';
import { normalizeWssRelayUrl } from '../lib/relayPolicy';
import {
  MAX_NIP29_EVENT_CONTENT,
  NIP29_CLIENT_WRITABLE_KINDS,
  NIP29_GROUP_ADMINS_KIND,
  NIP29_GROUP_LIST_KIND,
  NIP29_CHAT_KIND,
  NIP29_MODERATION_KINDS,
  NIP29_RELAY_AUTHORED_KINDS,
  buildGroupListTemplate,
  buildGroupMessageTemplate,
  buildJoinRequestTemplate,
  buildLeaveRequestTemplate,
  classifyRelayOkError,
  detectGroupMigrationWarnings,
  getMembershipState,
  isGroupAdmin,
  isValidNip29GroupId,
  parseGroupAdmins,
  parseGroupList,
  parseGroupMembers,
  parseGroupMessage,
  parseGroupMetadata,
  parseGroupModerationEvent,
  parseGroupLivekitParticipants,
  parseGroupPins,
  parseGroupRoles,
  selectPreviousRefs,
  validateNip29SignedEvent,
  validateNip29Tags,
  buildSubgroupTree,
  type GroupAdmins,
  type GroupList,
  type GroupListEntry,
  type GroupListSourceEvent,
  type GroupLivekitParticipants,
  type GroupMembers,
  type GroupMetadata,
  type GroupMigrationWarning,
  type GroupPins,
  type GroupRoles,
  type MembershipState,
  type Nip29Template,
  type RelayOkErrorKind,
  type SubgroupTree,
} from '../lib/nip29';

export type RelayGroupConnectionStatus =
  | 'idle'
  | 'invalid'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export type GroupPublishErrorKind = RelayOkErrorKind | 'signer' | 'offline' | 'timeout' | 'invalid' | 'connection';

export interface GroupPublishResult {
  accepted: boolean;
  message: string;
  errorKind: GroupPublishErrorKind | null;
  eventId?: string;
  event?: Event;
}

export interface RelayGroupMessage {
  id: string;
  pubkey: string;
  createdAt: number;
  content: string;
  previousRefs: string[];
}

interface RelayGroupSigner {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEvent & { id: string }): Promise<Event>;
}

interface PendingPublish {
  event: Event;
  resolve: (result: GroupPublishResult) => void;
  timer: ReturnType<typeof setTimeout>;
  authRetries: number;
  needsAuth: boolean;
  done: boolean;
}

interface GroupsStore {
  metadata: Record<string, GroupMetadata>;
  admins: Record<string, GroupAdmins>;
  members: Record<string, GroupMembers>;
  roles: Record<string, GroupRoles>;
  participants: Record<string, GroupLivekitParticipants>;
  pins: Record<string, GroupPins>;
  messages: Record<string, RelayGroupMessage[]>;
  moderation: Record<string, Event[]>;
  listEventsByAuthor: Record<string, Event>;
}

function emptyStore(): GroupsStore {
  return {
    metadata: {},
    admins: {},
    members: {},
    roles: {},
    participants: {},
    pins: {},
    messages: {},
    moderation: {},
    listEventsByAuthor: {},
  };
}

function fetchSigner(): RelayGroupSigner | null {
  const signer = (window as unknown as { nostr?: RelayGroupSigner }).nostr;
  return signer ?? null;
}

function upsertGroupRecord<T extends { groupId: string; createdAt: number; id?: string }>(
  record: Record<string, T>,
  value: T,
): Record<string, T> {
  const existing = record[value.groupId];
  if (existing) {
    if (existing.createdAt > value.createdAt) return record;
    if (existing.createdAt === value.createdAt && (existing.id ?? '') >= (value.id ?? '')) return record;
  }
  return { ...record, [value.groupId]: value };
}

function upsertListEvent(
  record: Record<string, Event>,
  event: Event,
): Record<string, Event> {
  const existing = record[event.pubkey];
  if (existing) {
    if (existing.created_at > event.created_at) return record;
    if (existing.created_at === event.created_at && existing.id >= event.id) return record;
  }
  return { ...record, [event.pubkey]: event };
}

function addMessage(
  messagesByGroup: Record<string, RelayGroupMessage[]>,
  groupId: string,
  message: RelayGroupMessage,
): Record<string, RelayGroupMessage[]> {
  const existing = messagesByGroup[groupId] ?? [];
  if (existing.some((item) => item.id === message.id)) return messagesByGroup;
  const next = [...existing, message]
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  if (next.length > 500) next.splice(0, next.length - 500);
  return { ...messagesByGroup, [groupId]: next };
}

function addModerationEvent(
  moderationByGroup: Record<string, Event[]>,
  groupId: string,
  event: Event,
): Record<string, Event[]> {
  const existing = moderationByGroup[groupId] ?? [];
  if (existing.some((item) => item.id === event.id)) return moderationByGroup;
  const next = [...existing, event]
    .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  if (next.length > 500) next.splice(0, next.length - 500);
  return { ...moderationByGroup, [groupId]: next };
}

function isValidGroupMessageEvent(event: Event): RelayGroupMessage | null {
  const parsed = parseGroupMessage(event);
  if (!parsed) return null;
  return {
    id: event.id,
    pubkey: event.pubkey,
    createdAt: parsed.createdAt,
    content: parsed.content,
    previousRefs: parsed.previousRefs,
  };
}

export interface UseRelayGroupsOptions {
  relay: string;
  userPubkey?: string | null;
  selectedGroupId?: string | null;
}

export function useRelayGroups({ relay, userPubkey, selectedGroupId: controlledSelectedGroupId }: UseRelayGroupsOptions) {
  const normalizedRelay = useMemo(() => normalizeWssRelayUrl(relay), [relay]);
  const relayInputPresent = relay.trim().length > 0;
  const relayError = normalizedRelay ? null : relayInputPresent ? 'Relay URL must be an allowed wss:// relay' : null;
  const normalizedUser = userPubkey && /^[0-9a-f]{64}$/i.test(userPubkey) ? userPubkey.toLowerCase() : null;

  const [connection, setConnection] = useState<RelayGroupConnectionStatus>('idle');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [relaySelfPubkey, setRelaySelfPubkey] = useState<string | null>(null);
  const [relayInfoError, setRelayInfoError] = useState<string | null>(null);
  const [store, setStore] = useState<GroupsStore>(emptyStore);
  const [friendPubkeys, setFriendPubkeys] = useState<string[]>([]);
  const [selectedGroupIdState, setSelectedGroupIdState] = useState<string | null>(controlledSelectedGroupId ?? null);
  const [loading, setLoading] = useState(false);
  const [lastNotice, setLastNotice] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const storeRef = useRef<GroupsStore>(store);
  const selectedGroupIdRef = useRef<string | null>(controlledSelectedGroupId ?? null);
  const socketRef = useRef<WebSocket | null>(null);
  const sendSignedRef = useRef<((event: Event) => Promise<GroupPublishResult>) | null>(null);
  const groupSyncRef = useRef<(() => void) | null>(null);
  const activeSubsRef = useRef(new Map<string, { filters: Filter[]; kind: string; groupId?: string }>());
  const pendingPublishesRef = useRef(new Map<string, PendingPublish>());
  const adminPubkeysRef = useRef<Set<string>>(new Set());
  const friendPubkeysRef = useRef<string[]>([]);
  const generationRef = useRef(0);

  const commitStore = useCallback((updater: (prev: GroupsStore) => GroupsStore) => {
    const next = updater(storeRef.current);
    storeRef.current = next;
    setStore(next);
  }, []);

  const selectedGroupId = controlledSelectedGroupId !== undefined
    ? controlledSelectedGroupId
    : selectedGroupIdState;

  const selectGroup = useCallback((id: string | null) => {
    const next = id && isValidNip29GroupId(id) ? id : null;
    if (controlledSelectedGroupId === undefined) setSelectedGroupIdState(next);
    selectedGroupIdRef.current = next;
    groupSyncRef.current?.();
  }, [controlledSelectedGroupId]);

  useEffect(() => {
    selectedGroupIdRef.current = selectedGroupId;
    groupSyncRef.current?.();
  }, [selectedGroupId]);

  useEffect(() => {
    if (!normalizedRelay) return;

    const generation = ++generationRef.current;
    const relayUrl = normalizedRelay;
    let cancelled = false;
    let ws: WebSocket | null = null;
    let selfResolved = false;
    let relaySelf: string | null = null;
    let pendingMetaEvents: Event[] = [];
    let subCounter = 0;
    let groupSub: { id: string; groupId: string } | null = null;
    let migrationSub: { id: string; key: string } | null = null;
    let authChain: Promise<void> = Promise.resolve();
    let authCompleted = false;

    activeSubsRef.current = new Map();
    adminPubkeysRef.current = new Set();
    friendPubkeysRef.current = [];
    storeRef.current = emptyStore();
    queueMicrotask(() => {
      if (cancelled || generation !== generationRef.current) return;
      setFriendPubkeys([]);
      setStore(emptyStore());
      setRelaySelfPubkey(null);
      setRelayInfoError(null);
      setConnection('connecting');
      setConnectionError(null);
      setLastNotice(null);
      setLoading(true);
    });

    const pendingMap = pendingPublishesRef.current;
    for (const [id, pending] of pendingMap) {
      if (!pending.done) {
        pending.done = true;
        clearTimeout(pending.timer);
        pending.resolve({ accepted: false, message: 'Relay connection changed', errorKind: 'offline', eventId: id });
      }
    }
    pendingMap.clear();

    const newSubId = (prefix: string): string => `rg${generation}_${prefix}_${subCounter++}`.slice(0, 64);

    const sendJson = (payload: unknown): boolean => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      try {
        ws.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    };

    const sendReq = (subId: string, filters: Filter[], kind: string, groupId?: string) => {
      activeSubsRef.current.set(subId, { filters, kind, groupId });
      if (ws?.readyState === WebSocket.OPEN) sendJson(['REQ', subId, ...filters]);
    };

    const closeSub = (subId: string) => {
      if (!activeSubsRef.current.has(subId)) return;
      activeSubsRef.current.delete(subId);
      if (ws?.readyState === WebSocket.OPEN) sendJson(['CLOSE', subId]);
    };

    const resendSubs = () => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      for (const [subId, sub] of activeSubsRef.current) {
        sendJson(['REQ', subId, ...sub.filters]);
      }
    };

    const resendPendingAfterAuth = () => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      for (const pending of pendingMap.values()) {
        if (pending.done || !pending.needsAuth) continue;
        pending.needsAuth = false;
        sendJson(['EVENT', pending.event]);
      }
    };

    const finishPending = (pending: PendingPublish, result: GroupPublishResult) => {
      if (pending.done) return;
      pending.done = true;
      clearTimeout(pending.timer);
      pendingMap.delete(pending.event.id);
      pending.resolve(result);
    };

    const queueAuth = (challenge: string) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const authWs = ws;
      const authGen = generation;
      authChain = authChain.then(async () => {
        const ok = await answerRelayAuth(authWs, relayUrl, challenge);
        if (!ok || cancelled || authGen !== generationRef.current) return;
        authCompleted = true;
        resendSubs();
        resendPendingAfterAuth();
      });
    };

    const applyAcceptedClientEvent = (event: Event) => {
      if (event.kind === NIP29_CHAT_KIND) {
        const message = isValidGroupMessageEvent(event);
        if (message) {
          const groupId = parseGroupMessage(event)?.groupId;
          if (groupId) {
            commitStore((prev) => ({
              ...prev,
              messages: addMessage(prev.messages, groupId, message),
            }));
          }
        }
        return;
      }
      if (NIP29_MODERATION_KINDS.has(event.kind)) {
        const parsed = parseGroupModerationEvent(event);
        if (parsed) {
          commitStore((prev) => ({
            ...prev,
            moderation: addModerationEvent(prev.moderation, parsed.groupId, event),
          }));
        }
        return;
      }
      if (event.kind === NIP29_GROUP_LIST_KIND) {
        if (parseGroupList(event)) {
          commitStore((prev) => ({
            ...prev,
            listEventsByAuthor: upsertListEvent(prev.listEventsByAuthor, event),
          }));
        }
      }
    };

    const sendSignedEvent = (event: Event): Promise<GroupPublishResult> => {
      return new Promise((resolve) => {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          resolve({ accepted: false, message: 'Relay is not connected', errorKind: 'offline', eventId: event.id });
          return;
        }
        const pending: PendingPublish = {
          event,
          resolve,
          timer: setTimeout(() => {
            finishPending(pending, {
              accepted: false,
              message: 'Relay did not acknowledge the event in time',
              errorKind: 'timeout',
              eventId: event.id,
            });
          }, 10000),
          authRetries: 0,
          needsAuth: false,
          done: false,
        };
        pendingMap.set(event.id, pending);
        if (!sendJson(['EVENT', event])) {
          finishPending(pending, {
            accepted: false,
            message: 'Could not send event to relay',
            errorKind: 'connection',
            eventId: event.id,
          });
        }
      });
    };
    sendSignedRef.current = sendSignedEvent;

    const updateMigrationSub = () => {
      const authors = [...new Set([
        ...adminPubkeysRef.current,
        ...friendPubkeysRef.current,
      ])].filter((pubkey) => /^[0-9a-f]{64}$/i.test(pubkey)).slice(0, 150).sort();
      if (authors.length === 0) {
        if (migrationSub) {
          closeSub(migrationSub.id);
          migrationSub = null;
        }
        return;
      }
      const key = authors.join(',');
      if (migrationSub?.key === key) return;
      if (migrationSub) closeSub(migrationSub.id);
      const id = newSubId('mig');
      migrationSub = { id, key };
      sendReq(id, [{ kinds: [NIP29_GROUP_LIST_KIND], authors, limit: Math.min(400, authors.length * 2 + 10) }], 'migration');
    };

    const processMetaEvent = (event: Event) => {
      if (!NIP29_RELAY_AUTHORED_KINDS.has(event.kind)) return;
      if (!relaySelf) {
        if (!selfResolved && pendingMetaEvents.length < 1000) pendingMetaEvents.push(event);
        return;
      }
      if (event.pubkey !== relaySelf) return;
      if (event.kind === 39000) {
        const metadata = parseGroupMetadata(event);
        if (metadata) {
          commitStore((prev) => ({ ...prev, metadata: upsertGroupRecord(prev.metadata, metadata) }));
        }
        return;
      }
      if (event.kind === NIP29_GROUP_ADMINS_KIND) {
        const admins = parseGroupAdmins(event);
        if (admins) {
          let changed = false;
          for (const admin of admins.admins) {
            if (!adminPubkeysRef.current.has(admin.pubkey)) {
              adminPubkeysRef.current.add(admin.pubkey);
              changed = true;
            }
          }
          commitStore((prev) => ({ ...prev, admins: upsertGroupRecord(prev.admins, admins) }));
          if (changed) updateMigrationSub();
        }
        return;
      }
      if (event.kind === 39002) {
        const members = parseGroupMembers(event);
        if (members) commitStore((prev) => ({ ...prev, members: upsertGroupRecord(prev.members, members) }));
        return;
      }
      if (event.kind === 39003) {
        const roles = parseGroupRoles(event);
        if (roles) commitStore((prev) => ({ ...prev, roles: upsertGroupRecord(prev.roles, roles) }));
        return;
      }
      if (event.kind === 39004) {
        const participants = parseGroupLivekitParticipants(event);
        if (participants) {
          commitStore((prev) => ({ ...prev, participants: upsertGroupRecord(prev.participants, participants) }));
        }
        return;
      }
      if (event.kind === 39005) {
        const pins = parseGroupPins(event);
        if (pins) commitStore((prev) => ({ ...prev, pins: upsertGroupRecord(prev.pins, pins) }));
      }
    };

    const resolveSelf = (self: string | null, error: string | null) => {
      if (cancelled) return;
      selfResolved = true;
      relaySelf = self;
      setRelaySelfPubkey(self);
      setRelayInfoError(error);
      const queued = pendingMetaEvents;
      pendingMetaEvents = [];
      if (self) for (const event of queued) processMetaEvent(event);
    };

    void fetchRelayInfo(relayUrl)
      .then((info) => {
        if (typeof info.self === 'string' && /^[0-9a-f]{64}$/i.test(info.self)) {
          resolveSelf(info.self.toLowerCase(), null);
        } else {
          resolveSelf(null, 'Relay NIP-11 document does not advertise a self pubkey; group metadata is not trusted');
        }
      })
      .catch((error: unknown) => {
        resolveSelf(null, error instanceof Error ? error.message : 'Could not fetch relay NIP-11 document');
      });

    try {
      ws = new WebSocket(relayUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not open relay connection';
      queueMicrotask(() => {
        if (cancelled || generation !== generationRef.current) return;
        setConnection('error');
        setConnectionError(message);
        setLoading(false);
      });
      return () => {
        cancelled = true;
      };
    }
    socketRef.current = ws;

    const metaSubId = newSubId('meta');
    const mineSubId = normalizedUser ? newSubId('mine') : null;
    const contactsSubId = normalizedUser ? newSubId('contacts') : null;

    sendReq(metaSubId, [{
      kinds: [39000, 39001, 39002, 39003, 39004, 39005],
      limit: 500,
    }], 'meta');
    if (normalizedUser && mineSubId) {
      sendReq(mineSubId, [{ kinds: [NIP29_GROUP_LIST_KIND], authors: [normalizedUser], limit: 5 }], 'mine');
    }
    if (normalizedUser && contactsSubId) {
      sendReq(contactsSubId, [{ kinds: [3], authors: [normalizedUser], limit: 2 }], 'contacts');
    }

    const syncGroupSub = () => {
      const wanted = selectedGroupIdRef.current;
      if (groupSub && (!wanted || groupSub.groupId !== wanted)) {
        closeSub(groupSub.id);
        groupSub = null;
      }
      if (!wanted || !isValidNip29GroupId(wanted)) return;
      if (groupSub?.groupId === wanted) return;
      const id = newSubId('grp');
      groupSub = { id, groupId: wanted };
      sendReq(id, [
        { kinds: [NIP29_CHAT_KIND], '#h': [wanted], limit: 100 },
        { kinds: [9000, 9001, 9002, 9005, 9007, 9008, 9009, 9010], '#h': [wanted], limit: 200 },
      ], 'group', wanted);
    };
    groupSyncRef.current = syncGroupSub;
    syncGroupSub();

    const handleEvent = (subId: string, raw: unknown) => {
      const sub = activeSubsRef.current.get(subId);
      if (!sub) return;
      if (!validateNip29SignedEvent(raw)) return;
      let event: Event;
      try {
        if (!verifyEvent(raw)) return;
        event = raw;
      } catch {
        return;
      }

      if (NIP29_RELAY_AUTHORED_KINDS.has(event.kind)) {
        processMetaEvent(event);
        return;
      }

      if (event.kind === NIP29_GROUP_LIST_KIND) {
        const isSelf = normalizedUser !== null && event.pubkey === normalizedUser;
        const isAdmin = adminPubkeysRef.current.has(event.pubkey);
        const isFriend = friendPubkeysRef.current.includes(event.pubkey);
        if (!isSelf && !isAdmin && !isFriend) return;
        if (!parseGroupList(event)) return;
        commitStore((prev) => ({
          ...prev,
          listEventsByAuthor: upsertListEvent(prev.listEventsByAuthor, event),
        }));
        return;
      }

      if (event.kind === 3) {
        if (!normalizedUser || event.pubkey !== normalizedUser) return;
        const follows: string[] = [];
        for (const tag of event.tags) {
          if (tag[0] !== 'p' || typeof tag[1] !== 'string' || !/^[0-9a-f]{64}$/i.test(tag[1])) continue;
          const pubkey = tag[1].toLowerCase();
          if (pubkey !== normalizedUser && !follows.includes(pubkey)) follows.push(pubkey);
          if (follows.length >= 200) break;
        }
        friendPubkeysRef.current = follows;
        setFriendPubkeys(follows);
        updateMigrationSub();
        return;
      }

      if (sub.kind === 'group' && sub.groupId) {
        if (event.kind === NIP29_CHAT_KIND) {
          const parsed = parseGroupMessage(event, sub.groupId);
          if (!parsed) return;
          const message: RelayGroupMessage = {
            id: event.id,
            pubkey: event.pubkey,
            createdAt: parsed.createdAt,
            content: parsed.content,
            previousRefs: parsed.previousRefs,
          };
          commitStore((prev) => ({
            ...prev,
            messages: addMessage(prev.messages, sub.groupId as string, message),
          }));
          return;
        }
        if (NIP29_MODERATION_KINDS.has(event.kind)) {
          const parsed = parseGroupModerationEvent(event, sub.groupId);
          if (!parsed) return;
          commitStore((prev) => ({
            ...prev,
            moderation: addModerationEvent(prev.moderation, sub.groupId as string, event),
          }));
        }
      }
    };

    ws.onopen = () => {
      if (cancelled || generation !== generationRef.current) return;
      setConnection('connected');
      setConnectionError(null);
      resendSubs();
      updateMigrationSub();
      syncGroupSub();
    };

    ws.onmessage = (messageEvent) => {
      if (cancelled || generation !== generationRef.current) return;
      if (typeof messageEvent.data !== 'string' || messageEvent.data.length > 512 * 1024) return;
      let data: unknown;
      try {
        data = JSON.parse(messageEvent.data);
      } catch {
        return;
      }
      if (!Array.isArray(data) || data.length < 2) return;
      const type = data[0];
      if (type === 'AUTH') {
        if (typeof data[1] === 'string' && data[1].length <= 512) queueAuth(data[1]);
        return;
      }
      if (type === 'NOTICE') {
        if (typeof data[1] === 'string') setLastNotice(data[1].slice(0, 500));
        return;
      }
      if (type === 'EVENT') {
        if (typeof data[1] !== 'string') return;
        handleEvent(data[1], data[2]);
        return;
      }
      if (type === 'EOSE') {
        if (data[1] === metaSubId || data[1] === mineSubId) setLoading(false);
        return;
      }
      if (type === 'CLOSED') {
        if (typeof data[1] === 'string' && activeSubsRef.current.has(data[1])) {
          const reason = typeof data[2] === 'string' ? data[2].slice(0, 500) : '';
          if (reason) setLastNotice(reason);
        }
        return;
      }
      if (type === 'OK') {
        const id = data[1];
        if (typeof id !== 'string') return;
        const pending = pendingMap.get(id);
        if (!pending || pending.done) return;
        const accepted = data[2] === true;
        const message = typeof data[3] === 'string' ? data[3].slice(0, 1000) : '';
        if (accepted) {
          applyAcceptedClientEvent(pending.event);
          finishPending(pending, {
            accepted: true,
            message: message || 'Accepted by relay',
            errorKind: null,
            eventId: pending.event.id,
            event: pending.event,
          });
          return;
        }
        if (/auth-required|restricted/i.test(message) && pending.authRetries < 1) {
          pending.authRetries += 1;
          if (authCompleted) {
            sendJson(['EVENT', pending.event]);
          } else {
            pending.needsAuth = true;
          }
          return;
        }
        finishPending(pending, {
          accepted: false,
          message: message || 'Relay rejected the event',
          errorKind: classifyRelayOkError(message),
          eventId: pending.event.id,
        });
      }
    };

    ws.onerror = () => {
      if (cancelled || generation !== generationRef.current) return;
      setConnectionError('Relay connection error');
    };

    ws.onclose = (event) => {
      if (cancelled || generation !== generationRef.current) return;
      setConnection('disconnected');
      setConnectionError(`Relay connection closed${event.code ? ` (${event.code})` : ''}`);
      setLoading(false);
      for (const pending of [...pendingMap.values()]) {
        finishPending(pending, {
          accepted: false,
          message: 'Relay connection closed before acknowledgement',
          errorKind: 'connection',
          eventId: pending.event.id,
        });
      }
    };

    const safetyTimer = setTimeout(() => {
      if (!cancelled) setLoading(false);
    }, 6000);

    return () => {
      cancelled = true;
      clearTimeout(safetyTimer);
      groupSyncRef.current = null;
      if (sendSignedRef.current === sendSignedEvent) sendSignedRef.current = null;
      for (const pending of [...pendingMap.values()]) {
        finishPending(pending, {
          accepted: false,
          message: 'Relay connection closed',
          errorKind: 'offline',
          eventId: pending.event.id,
        });
      }
      pendingMap.clear();
      activeSubsRef.current.clear();
      if (socketRef.current === ws) socketRef.current = null;
      try {
        ws?.close();
      } catch {
        // ignore close failures
      }
    };
  }, [normalizedRelay, normalizedUser, refreshNonce, commitStore]);

  const publishTemplate = useCallback(async (template: Nip29Template): Promise<GroupPublishResult> => {
    if (!NIP29_CLIENT_WRITABLE_KINDS.has(template.kind)) {
      return { accepted: false, message: 'This event kind is relay-generated and cannot be published by a client', errorKind: 'invalid' };
    }
    if (!Number.isInteger(template.kind) || template.kind < 0 || template.kind > 65535) {
      return { accepted: false, message: 'Invalid event kind', errorKind: 'invalid' };
    }
    if (typeof template.content !== 'string' || template.content.length > MAX_NIP29_EVENT_CONTENT) {
      return { accepted: false, message: 'Event content is too large', errorKind: 'invalid' };
    }
    if (!Number.isInteger(template.created_at) || template.created_at < 0) {
      return { accepted: false, message: 'Invalid event timestamp', errorKind: 'invalid' };
    }
    if (!validateNip29Tags(template.tags)) {
      return { accepted: false, message: 'Event tags exceed NIP-29 limits', errorKind: 'invalid' };
    }
    if (!normalizedRelay) {
      return { accepted: false, message: 'Relay URL must be an allowed wss:// relay', errorKind: 'offline' };
    }
    if (!normalizedUser) {
      return { accepted: false, message: 'Log in with a Nostr signer to publish in a group', errorKind: 'signer' };
    }
    const signer = fetchSigner();
    if (!signer) {
      return { accepted: false, message: 'No Nostr signer available', errorKind: 'signer' };
    }
    try {
      const pubkey = await signer.getPublicKey();
      if (!/^[0-9a-f]{64}$/i.test(pubkey)) {
        return { accepted: false, message: 'Signer returned an invalid public key', errorKind: 'signer' };
      }
      if (pubkey.toLowerCase() !== normalizedUser) {
        return { accepted: false, message: 'Active signer does not match your logged-in account', errorKind: 'signer' };
      }
      const unsigned: UnsignedEvent = {
        kind: template.kind,
        created_at: template.created_at,
        tags: template.tags,
        content: template.content,
        pubkey: pubkey.toLowerCase(),
      };
      const id = getEventHash(unsigned);
      const signed = await signer.signEvent({ ...unsigned, id });
      if (!signed || !verifyEvent(signed)) {
        return { accepted: false, message: 'Signer returned an invalid event signature', errorKind: 'invalid' };
      }
      if (!validateNip29SignedEvent(signed)) {
        return { accepted: false, message: 'Signed event exceeds NIP-29 size limits', errorKind: 'invalid' };
      }
      const send = sendSignedRef.current;
      if (!send) {
        return { accepted: false, message: 'Relay is not connected to the pinned relay', errorKind: 'offline' };
      }
      return await send(signed);
    } catch (error) {
      return {
        accepted: false,
        message: error instanceof Error ? error.message : 'Could not sign event',
        errorKind: 'signer',
      };
    }
  }, [normalizedRelay, normalizedUser]);

  const sendMessage = useCallback(async (groupId: string, content: string): Promise<GroupPublishResult> => {
    if (!isValidNip29GroupId(groupId)) {
      return { accepted: false, message: 'Invalid group id', errorKind: 'invalid' };
    }
    const messages = storeRef.current.messages[groupId] ?? [];
    const previousRefs = selectPreviousRefs(messages, normalizedUser, 6);
    let template: Nip29Template;
    try {
      template = buildGroupMessageTemplate({ groupId, content, previousRefs });
    } catch (error) {
      return {
        accepted: false,
        message: error instanceof Error ? error.message : 'Invalid message',
        errorKind: 'invalid',
      };
    }
    return publishTemplate(template);
  }, [publishTemplate, normalizedUser]);

  const joinGroup = useCallback(async (groupId: string, code?: string, reason?: string): Promise<GroupPublishResult> => {
    let template: Nip29Template;
    try {
      template = buildJoinRequestTemplate({ groupId, code, reason });
    } catch (error) {
      return {
        accepted: false,
        message: error instanceof Error ? error.message : 'Invalid join request',
        errorKind: 'invalid',
      };
    }
    return publishTemplate(template);
  }, [publishTemplate]);

  const leaveGroup = useCallback(async (groupId: string, reason?: string): Promise<GroupPublishResult> => {
    let template: Nip29Template;
    try {
      template = buildLeaveRequestTemplate({ groupId, reason });
    } catch (error) {
      return {
        accepted: false,
        message: error instanceof Error ? error.message : 'Invalid leave request',
        errorKind: 'invalid',
      };
    }
    return publishTemplate(template);
  }, [publishTemplate]);

  const saveMyGroups = useCallback(async (entries: GroupListEntry[]): Promise<GroupPublishResult> => {
    let template: Nip29Template;
    try {
      template = buildGroupListTemplate({ entries });
    } catch (error) {
      return {
        accepted: false,
        message: error instanceof Error ? error.message : 'Invalid group list',
        errorKind: 'invalid',
      };
    }
    return publishTemplate(template);
  }, [publishTemplate]);

  const refresh = useCallback(() => {
    setRefreshNonce((value) => value + 1);
  }, []);

  const groups = useMemo(() => Object.values(store.metadata), [store.metadata]);
  const groupTree: SubgroupTree = useMemo(() => buildSubgroupTree(groups), [groups]);

  const myGroupList: GroupList | null = useMemo(() => {
    if (!normalizedUser) return null;
    const event = store.listEventsByAuthor[normalizedUser];
    return event ? parseGroupList(event) : null;
  }, [store.listEventsByAuthor, normalizedUser]);
  const myGroups = useMemo(() => myGroupList?.entries ?? [], [myGroupList]);

  const currentRelayUrl = normalizedRelay;
  const migrationWarnings: GroupMigrationWarning[] = useMemo(() => {
    if (!currentRelayUrl) return [];
    const adminPubkeys = new Set<string>();
    for (const admins of Object.values(store.admins)) {
      for (const admin of admins.admins) adminPubkeys.add(admin.pubkey);
    }
    const adminSet = adminPubkeys;
    const friendSet = new Set(friendPubkeys);
    const groupIds = new Set<string>();
    for (const metadata of groups) groupIds.add(metadata.groupId);
    if (selectedGroupId) groupIds.add(selectedGroupId);
    if (myGroupList) for (const entry of myGroupList.entries) groupIds.add(entry.groupId);
    const allSources: GroupListSourceEvent[] = Object.entries(store.listEventsByAuthor).map(([pubkey, event]) => ({
      event,
      pubkey,
      role: normalizedUser && pubkey === normalizedUser
        ? 'self'
        : adminSet.has(pubkey)
          ? 'admin'
          : friendSet.has(pubkey)
            ? 'friend'
            : 'unknown',
    }));
    if (allSources.length === 0) return [];
    const seen = new Set<string>();
    const warnings: GroupMigrationWarning[] = [];
    for (const groupId of groupIds) {
      for (const warning of detectGroupMigrationWarnings({ groupId, currentRelayUrl, sources: allSources })) {
        const key = `${warning.groupId}\n${warning.newRelayUrl}`;
        if (seen.has(key)) continue;
        seen.add(key);
        warnings.push(warning);
      }
    }
    return warnings;
  }, [
    store.admins,
    store.listEventsByAuthor,
    groups,
    selectedGroupId,
    myGroupList,
    friendPubkeys,
    normalizedUser,
    currentRelayUrl,
  ]);

  const selectedMetadata = selectedGroupId ? store.metadata[selectedGroupId] : undefined;
  const selectedAdmins = selectedGroupId ? store.admins[selectedGroupId] : undefined;
  const selectedMembers = selectedGroupId ? store.members[selectedGroupId] : undefined;
  const selectedRoles = selectedGroupId ? store.roles[selectedGroupId] : undefined;
  const selectedPins = selectedGroupId ? store.pins[selectedGroupId] : undefined;
  const selectedMessages = selectedGroupId ? store.messages[selectedGroupId] ?? [] : [];
  const membership: MembershipState = useMemo(() => {
    const events = selectedGroupId ? store.moderation[selectedGroupId] ?? [] : [];
    return getMembershipState(events, normalizedUser ?? '', selectedGroupId ?? undefined);
  }, [store.moderation, normalizedUser, selectedGroupId]);
  const isSelectedAdmin = isGroupAdmin(selectedAdmins ?? null, normalizedUser);
  const selectedSubgroups = selectedGroupId
    ? groupTree.byId.get(selectedGroupId)?.children ?? []
    : [];
  const effectiveConnection: RelayGroupConnectionStatus = normalizedRelay
    ? connection
    : relayInputPresent
      ? 'invalid'
      : 'idle';
  const effectiveConnectionError = normalizedRelay
    ? connectionError
    : relayInputPresent
      ? 'Relay URL must be an allowed wss:// relay'
      : null;

  return {
    relayUrl: normalizedRelay,
    relayError,
    connection: effectiveConnection,
    connectionError: effectiveConnectionError,
    relaySelfPubkey,
    relayInfoError,
    loading,
    groups,
    groupTree,
    myGroupList,
    myGroups,
    selectedGroupId,
    selectGroup,
    selectedGroup: {
      groupId: selectedGroupId,
      metadata: selectedMetadata,
      admins: selectedAdmins,
      members: selectedMembers,
      roles: selectedRoles,
      pins: selectedPins,
      messages: selectedMessages,
      membership,
      isAdmin: isSelectedAdmin,
      subgroups: selectedSubgroups,
    },
    migrationWarnings,
    lastNotice,
    refresh,
    publishTemplate,
    sendMessage,
    joinGroup,
    leaveGroup,
    saveMyGroups,
  };
}
