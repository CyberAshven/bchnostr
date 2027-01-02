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
  MAX_NIP29_META_EVENTS_PER_CONNECTION,
  NIP29_ADMIN_CACHE_STORAGE_KEY,
  canProcessNip29Event,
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
  cachedAdminPubkeys,
  cachedAdminsForGroup,
  cachedGroupIds,
  classifyRelayOkError,
  collectNip29OutboxRelays,
  createNip29PendingQueue,
  detectGroupMigrationWarnings,
  drainNip29PendingQueue,
  enqueueNip29PendingEvent,
  estimateNip29EventBytes,
  getMembershipState,
  getOwnRecordValue,
  isGroupAdmin,
  isNewerNip01Replaceable,
  isNip29AuthRetryable,
  isNip29RelaySelfMismatch,
  isValidNip29GroupId,
  orderNip29MigrationAuthors,
  parseGroupAdmins,
  parseGroupAdminCache,
  parseGroupList,
  parseGroupMembers,
  parseGroupMessage,
  parseGroupMetadata,
  parseGroupModerationEvent,
  parseGroupLivekitParticipants,
  parseGroupPins,
  parseGroupRoles,
  prepareBoundedGroupMap,
  selectPreviousRefs,
  serializeGroupAdminCache,
  setOwnRecordValue,
  upsertBoundedGroupRecord,
  upsertBoundedListEvent,
  upsertGroupAdminCache,
  validateNip29SignedEvent,
  validateNip29Tags,
  buildSubgroupTree,
  type CachedGroupAdmins,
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

function loadCachedGroupAdmins(): CachedGroupAdmins[] {
  try {
    return parseGroupAdminCache(localStorage.getItem(NIP29_ADMIN_CACHE_STORAGE_KEY));
  } catch {
    return [];
  }
}

function persistCachedGroupAdmins(records: readonly CachedGroupAdmins[]): void {
  try {
    localStorage.setItem(NIP29_ADMIN_CACHE_STORAGE_KEY, serializeGroupAdminCache(records));
  } catch {
    // localStorage may be unavailable or full
  }
}

function loadOutboxRelays(): string[] {
  try {
    return collectNip29OutboxRelays(localStorage.getItem('nostr:app-config'));
  } catch {
    return collectNip29OutboxRelays(null);
  }
}

function addMessage(
  messagesByGroup: Record<string, RelayGroupMessage[]>,
  groupId: string,
  message: RelayGroupMessage,
): Record<string, RelayGroupMessage[]> {
  const bounded = prepareBoundedGroupMap(messagesByGroup, groupId);
  const existing = getOwnRecordValue(bounded, groupId) ?? [];
  if (existing.some((item) => item.id === message.id)) return bounded;
  const next = [...existing, message]
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  if (next.length > 500) next.splice(0, next.length - 500);
  return setOwnRecordValue(bounded, groupId, next);
}

function addModerationEvent(
  moderationByGroup: Record<string, Event[]>,
  groupId: string,
  event: Event,
): Record<string, Event[]> {
  const bounded = prepareBoundedGroupMap(moderationByGroup, groupId);
  const existing = getOwnRecordValue(bounded, groupId) ?? [];
  if (existing.some((item) => item.id === event.id)) return bounded;
  const next = [...existing, event]
    .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  if (next.length > 500) next.splice(0, next.length - 500);
  return setOwnRecordValue(bounded, groupId, next);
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
  expectedRelaySelfPubkey?: string | null;
}

export function useRelayGroups({
  relay,
  userPubkey,
  selectedGroupId: controlledSelectedGroupId,
  expectedRelaySelfPubkey,
}: UseRelayGroupsOptions) {
  const normalizedRelay = useMemo(() => normalizeWssRelayUrl(relay), [relay]);
  const relayInputPresent = relay.trim().length > 0;
  const relayError = normalizedRelay ? null : relayInputPresent ? 'Relay URL must be an allowed wss:// relay' : null;
  const normalizedUser = userPubkey && /^[0-9a-f]{64}$/i.test(userPubkey) ? userPubkey.toLowerCase() : null;
  const normalizedExpectedSelf = expectedRelaySelfPubkey && /^[0-9a-f]{64}$/i.test(expectedRelaySelfPubkey)
    ? expectedRelaySelfPubkey.toLowerCase()
    : null;

  const [connection, setConnection] = useState<RelayGroupConnectionStatus>('idle');
  const [connectionRelayUrl, setConnectionRelayUrl] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [relaySelfPubkey, setRelaySelfPubkey] = useState<string | null>(null);
  const [relayInfoError, setRelayInfoError] = useState<string | null>(null);
  const [store, setStore] = useState<GroupsStore>(emptyStore);
  const [friendPubkeys, setFriendPubkeys] = useState<string[]>([]);
  const [selectedGroupIdState, setSelectedGroupIdState] = useState<string | null>(() => (
    controlledSelectedGroupId && isValidNip29GroupId(controlledSelectedGroupId) ? controlledSelectedGroupId : null
  ));
  const [loading, setLoading] = useState(false);
  const [lastNotice, setLastNotice] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [cachedAdminRecords, setCachedAdminRecords] = useState<CachedGroupAdmins[]>(() => loadCachedGroupAdmins());
  const [outboxListEventsByAuthor, setOutboxListEventsByAuthor] = useState<Record<string, Event>>({});

  const storeRef = useRef<GroupsStore>(store);
  const cachedAdminRecordsRef = useRef<CachedGroupAdmins[]>(cachedAdminRecords);
  const selectedGroupIdRef = useRef<string | null>(
    controlledSelectedGroupId && isValidNip29GroupId(controlledSelectedGroupId) ? controlledSelectedGroupId : null,
  );
  const socketRef = useRef<WebSocket | null>(null);
  const sendSignedRef = useRef<((event: Event) => Promise<GroupPublishResult>) | null>(null);
  const groupSyncRef = useRef<(() => void) | null>(null);
  const activeSubsRef = useRef(new Map<string, { filters: Filter[]; kind: string; groupId?: string }>());
  const pendingPublishesRef = useRef(new Map<string, PendingPublish>());
  const adminPubkeysRef = useRef<Set<string>>(new Set());
  const friendPubkeysRef = useRef<string[]>([]);
  const generationRef = useRef(0);
  const outboxSubCounterRef = useRef(0);

  const commitStore = useCallback((updater: (prev: GroupsStore) => GroupsStore) => {
    const next = updater(storeRef.current);
    storeRef.current = next;
    setStore(next);
  }, [setStore]);

  const rawSelectedGroupId = controlledSelectedGroupId !== undefined
    ? controlledSelectedGroupId
    : selectedGroupIdState;
  const selectedGroupId = rawSelectedGroupId && isValidNip29GroupId(rawSelectedGroupId)
    ? rawSelectedGroupId
    : null;
  const relaySelfMismatch = isNip29RelaySelfMismatch(normalizedExpectedSelf, relaySelfPubkey);
  const relaySelfUnverified = Boolean(normalizedExpectedSelf && !relaySelfPubkey);
  const relaySelfMatchesExpected = !normalizedExpectedSelf || relaySelfPubkey === normalizedExpectedSelf;
  const connectionForCurrentRelay: RelayGroupConnectionStatus = normalizedRelay
    ? (connectionRelayUrl === normalizedRelay ? connection : 'connecting')
    : connection;
  const pinnedUnavailable = !normalizedRelay
    || connectionForCurrentRelay === 'disconnected'
    || connectionForCurrentRelay === 'error';

  const selectGroup = useCallback((id: string | null) => {
    const next = id && isValidNip29GroupId(id) ? id : null;
    if (controlledSelectedGroupId === undefined) setSelectedGroupIdState(next);
    selectedGroupIdRef.current = next;
    groupSyncRef.current?.();
  }, [controlledSelectedGroupId, setSelectedGroupIdState]);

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
    const pendingMetaQueue = createNip29PendingQueue<Event>();
    let metaEventsReceived = 0;
    const nonMetaCountBySub = new Map<string, number>();
    let subCounter = 0;
    let groupSub: { id: string; groupId: string } | null = null;
    let migrationSub: { id: string; key: string } | null = null;
    let authChain: Promise<void> = Promise.resolve();
    let authCompleted = false;
    let authPendingCount = 0;

    activeSubsRef.current = new Map();
    const restoredAdminCache = loadCachedGroupAdmins();
    const cacheChanged = serializeGroupAdminCache(restoredAdminCache) !== serializeGroupAdminCache(cachedAdminRecordsRef.current);
    if (restoredAdminCache.length > 0) {
      cachedAdminRecordsRef.current = restoredAdminCache;
    }
    adminPubkeysRef.current = new Set(cachedAdminPubkeys(cachedAdminRecordsRef.current, { relayUrl }));
    friendPubkeysRef.current = [];
    storeRef.current = emptyStore();
    queueMicrotask(() => {
      if (cancelled || generation !== generationRef.current) return;
      if (cacheChanged) setCachedAdminRecords(cachedAdminRecordsRef.current);
      setFriendPubkeys((prev) => (prev.length === 0 ? prev : []));
      setStore(emptyStore());
      setRelaySelfPubkey(null);
      setRelayInfoError(null);
      setConnection('connecting');
      setConnectionRelayUrl(relayUrl);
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
      nonMetaCountBySub.delete(subId);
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
      authPendingCount += 1;
      authChain = authChain.then(async () => {
        try {
          let ok = false;
          for (let attempt = 0; attempt < 10 && !ok; attempt += 1) {
            if (cancelled || authGen !== generationRef.current || authWs.readyState !== WebSocket.OPEN) return;
            ok = await answerRelayAuth(authWs, relayUrl, challenge);
            if (!ok && attempt < 9) {
              await new Promise((resolve) => setTimeout(resolve, 500));
            }
          }
          if (cancelled || authGen !== generationRef.current) return;
          if (!ok) {
            for (const pending of [...pendingMap.values()]) {
              if (pending.needsAuth) {
                finishPending(pending, {
                  accepted: false,
                  message: 'Relay AUTH failed',
                  errorKind: 'auth',
                  eventId: pending.event.id,
                });
              }
            }
            return;
          }
          authCompleted = true;
          resendSubs();
          resendPendingAfterAuth();
        } finally {
          authPendingCount = Math.max(0, authPendingCount - 1);
        }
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
            listEventsByAuthor: upsertBoundedListEvent(prev.listEventsByAuthor, event),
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
        if (!selfResolved) {
          enqueueNip29PendingEvent(pendingMetaQueue, event, estimateNip29EventBytes(event));
        }
        return;
      }
      if (event.pubkey !== relaySelf) return;
      if (event.kind === 39000) {
        const metadata = parseGroupMetadata(event);
        if (metadata) {
          commitStore((prev) => ({ ...prev, metadata: upsertBoundedGroupRecord(prev.metadata, metadata) }));
        }
        return;
      }
      if (event.kind === NIP29_GROUP_ADMINS_KIND) {
        const admins = parseGroupAdmins(event);
        if (admins) {
          const updatedCache = upsertGroupAdminCache(cachedAdminRecordsRef.current, {
            relayUrl,
            groupId: admins.groupId,
            admins: admins.admins.map((admin) => admin.pubkey),
            updatedAt: admins.createdAt,
            id: admins.id,
          });
          cachedAdminRecordsRef.current = updatedCache;
          persistCachedGroupAdmins(updatedCache);
          setCachedAdminRecords(updatedCache);
          adminPubkeysRef.current = new Set(cachedAdminPubkeys(updatedCache, { relayUrl }));
          commitStore((prev) => ({ ...prev, admins: upsertBoundedGroupRecord(prev.admins, admins) }));
          updateMigrationSub();
        }
        return;
      }
      if (event.kind === 39002) {
        const members = parseGroupMembers(event);
        if (members) commitStore((prev) => ({ ...prev, members: upsertBoundedGroupRecord(prev.members, members) }));
        return;
      }
      if (event.kind === 39003) {
        const roles = parseGroupRoles(event);
        if (roles) commitStore((prev) => ({ ...prev, roles: upsertBoundedGroupRecord(prev.roles, roles) }));
        return;
      }
      if (event.kind === 39004) {
        const participants = parseGroupLivekitParticipants(event);
        if (participants) {
          commitStore((prev) => ({
            ...prev,
            participants: upsertBoundedGroupRecord(prev.participants, participants),
          }));
        }
        return;
      }
      if (event.kind === 39005) {
        const pins = parseGroupPins(event);
        if (pins) commitStore((prev) => ({ ...prev, pins: upsertBoundedGroupRecord(prev.pins, pins) }));
      }
    };

    const resolveSelf = (self: string | null, error: string | null) => {
      if (cancelled) return;
      selfResolved = true;
      relaySelf = self;
      setRelaySelfPubkey(self);
      setRelayInfoError(error);
      const queued = drainNip29PendingQueue(pendingMetaQueue);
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
        setConnectionRelayUrl(relayUrl);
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
        if (metaEventsReceived >= MAX_NIP29_META_EVENTS_PER_CONNECTION) return;
        metaEventsReceived += 1;
        processMetaEvent(event);
        return;
      }
      const received = nonMetaCountBySub.get(subId) ?? 0;
      if (!canProcessNip29Event(received)) return;
      nonMetaCountBySub.set(subId, received + 1);

      if (event.kind === NIP29_GROUP_LIST_KIND) {
        const isSelf = normalizedUser !== null && event.pubkey === normalizedUser;
        const isAdmin = adminPubkeysRef.current.has(event.pubkey);
        const isFriend = friendPubkeysRef.current.includes(event.pubkey);
        if (!isSelf && !isAdmin && !isFriend) return;
        if (!parseGroupList(event)) return;
        commitStore((prev) => ({
          ...prev,
          listEventsByAuthor: upsertBoundedListEvent(prev.listEventsByAuthor, event),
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
      setConnectionRelayUrl(relayUrl);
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
        if (isNip29AuthRetryable(message, authPendingCount > 0) && pending.authRetries < 1) {
          pending.authRetries += 1;
          if (authCompleted && authPendingCount === 0) {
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
      setConnectionRelayUrl(relayUrl);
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

  // Independent kind:10009 migration/fork check over the user's configured
  // read/outbox relays. This does not use the pinned group socket or generic
  // Nostr hooks/cache, and also runs while the pinned relay is unavailable.
  useEffect(() => {
    const relayAdmins = normalizedRelay
      ? cachedAdminPubkeys(cachedAdminRecords, { relayUrl: normalizedRelay })
      : [];
    const authors = orderNip29MigrationAuthors({
      selfPubkey: normalizedUser,
      friendPubkeys,
      relayAdminPubkeys: relayAdmins,
    });
    if (authors.length === 0) return;
    const relays = loadOutboxRelays();
    if (relays.length === 0) return;
    const authorLookup = new Set(authors);
    const filter = {
      kinds: [NIP29_GROUP_LIST_KIND],
      authors,
      limit: Math.min(400, authors.length * 2 + 10),
    };
    let cancelled = false;
    const sockets: WebSocket[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];

    for (const outboxRelay of relays) {
      try {
        const ws = new WebSocket(outboxRelay);
        sockets.push(ws);
        let finished = false;
        outboxSubCounterRef.current += 1;
        const subId = `n29mig_${outboxSubCounterRef.current}`.slice(0, 64);
        const finish = () => {
          if (finished) return;
          finished = true;
          try {
            ws.close();
          } catch {
            // ignore close failures
          }
        };
        timers.push(setTimeout(finish, 8000));
        ws.onopen = () => {
          if (cancelled || finished) return;
          try {
            ws.send(JSON.stringify(['REQ', subId, filter]));
          } catch {
            finish();
          }
        };
        ws.onmessage = (messageEvent) => {
          if (cancelled || finished) return;
          if (typeof messageEvent.data !== 'string' || messageEvent.data.length > 512 * 1024) return;
          let data: unknown;
          try {
            data = JSON.parse(messageEvent.data);
          } catch {
            return;
          }
          if (!Array.isArray(data) || data.length < 2) return;
          if (data[0] === 'AUTH' && typeof data[1] === 'string' && data[1].length <= 512) {
            void answerRelayAuth(ws, outboxRelay, data[1]).then((ok) => {
              if (!ok || cancelled || finished || ws.readyState !== WebSocket.OPEN) return;
              try {
                ws.send(JSON.stringify(['REQ', subId, filter]));
              } catch {
                finish();
              }
            });
            return;
          }
          if (data[0] === 'EOSE' && data[1] === subId) {
            finish();
            return;
          }
          if (data[0] !== 'EVENT' || data[1] !== subId) return;
          const raw = data[2];
          if (!validateNip29SignedEvent(raw)) return;
          let event: Event;
          try {
            if (!verifyEvent(raw)) return;
            event = raw;
          } catch {
            return;
          }
          if (event.kind !== NIP29_GROUP_LIST_KIND || !authorLookup.has(event.pubkey)) return;
          if (!parseGroupList(event)) return;
          if (cancelled || finished) return;
          setOutboxListEventsByAuthor((prev) => upsertBoundedListEvent(prev, event));
        };
        ws.onerror = finish;
        ws.onclose = finish;
      } catch {
        // skip unusable relay entries; never affects pinned connectivity
      }
    }

    return () => {
      cancelled = true;
      for (const timer of timers) clearTimeout(timer);
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {
          // ignore close failures
        }
      }
    };
  }, [normalizedRelay, normalizedUser, friendPubkeys, cachedAdminRecords, pinnedUnavailable, refreshNonce]);

  const publishTemplate = useCallback(async (
    template: Nip29Template,
    options?: { signal?: AbortSignal },
  ): Promise<GroupPublishResult> => {
    const signal = options?.signal;
    const cancelledResult = (): GroupPublishResult => ({
      accepted: false,
      message: 'Publish cancelled',
      errorKind: 'offline',
    });
    if (signal?.aborted) return cancelledResult();
    if (!NIP29_CLIENT_WRITABLE_KINDS.has(template.kind)) {
      return { accepted: false, message: 'This event kind is relay-generated and cannot be published by a client', errorKind: 'invalid' };
    }
    if (!relaySelfMatchesExpected) {
      return {
        accepted: false,
        message: relaySelfMismatch
          ? 'Relay NIP-11 self pubkey does not match the group naddr pubkey; writes are disabled'
          : 'Waiting for the relay NIP-11 self pubkey before enabling group writes',
        errorKind: 'invalid',
      };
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
      if (signal?.aborted) return cancelledResult();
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
      if (signal?.aborted) return cancelledResult();
      const signed = await signer.signEvent({ ...unsigned, id });
      if (signal?.aborted) return cancelledResult();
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
      if (signal?.aborted) return cancelledResult();
      return await send(signed);
    } catch (error) {
      return {
        accepted: false,
        message: error instanceof Error ? error.message : 'Could not sign event',
        errorKind: 'signer',
      };
    }
  }, [normalizedRelay, normalizedUser, relaySelfMatchesExpected, relaySelfMismatch]);

  const sendMessage = useCallback(async (groupId: string, content: string): Promise<GroupPublishResult> => {
    if (!isValidNip29GroupId(groupId)) {
      return { accepted: false, message: 'Invalid group id', errorKind: 'invalid' };
    }
    const messages = getOwnRecordValue(storeRef.current.messages, groupId) ?? [];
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

  const saveMyGroups = useCallback(async (
    entries: GroupListEntry[],
    options?: { signal?: AbortSignal },
  ): Promise<GroupPublishResult> => {
    if (options?.signal?.aborted) {
      return { accepted: false, message: 'Publish cancelled', errorKind: 'offline' };
    }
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
    return publishTemplate(template, options);
  }, [publishTemplate]);

  const refresh = useCallback(() => {
    setRefreshNonce((value) => value + 1);
  }, [setRefreshNonce]);

  const groups = useMemo(() => Object.values(store.metadata), [store.metadata]);
  const groupTree: SubgroupTree = useMemo(() => buildSubgroupTree(groups), [groups]);

  const selfListEvent = useMemo(() => {
    if (!normalizedUser) return null;
    const fromStore = getOwnRecordValue(store.listEventsByAuthor, normalizedUser);
    const fromOutbox = getOwnRecordValue(outboxListEventsByAuthor, normalizedUser);
    if (!fromStore) return fromOutbox ?? null;
    if (!fromOutbox) return fromStore;
    return isNewerNip01Replaceable(fromStore.created_at, fromStore.id, fromOutbox.created_at, fromOutbox.id)
      ? fromOutbox
      : fromStore;
  }, [store.listEventsByAuthor, outboxListEventsByAuthor, normalizedUser]);
  const myGroupList: GroupList | null = useMemo(
    () => (selfListEvent ? parseGroupList(selfListEvent) : null),
    [selfListEvent],
  );
  const myGroups = useMemo(() => myGroupList?.entries ?? [], [myGroupList]);

  const currentRelayUrl = normalizedRelay;
  const migrationWarnings: GroupMigrationWarning[] = useMemo(() => {
    if (!currentRelayUrl) return [];
    let combinedListEvents: Record<string, Event> = { ...outboxListEventsByAuthor };
    for (const [pubkey, event] of Object.entries(store.listEventsByAuthor)) {
      const existing = getOwnRecordValue(combinedListEvents, pubkey);
      if (!existing || isNewerNip01Replaceable(existing.created_at, existing.id, event.created_at, event.id)) {
        combinedListEvents = setOwnRecordValue(combinedListEvents, pubkey, event);
      }
    }
    const friendSet = new Set(friendPubkeys);
    const groupIds = new Set<string>();
    for (const metadata of groups) groupIds.add(metadata.groupId);
    if (selectedGroupId) groupIds.add(selectedGroupId);
    if (myGroupList) for (const entry of myGroupList.entries) groupIds.add(entry.groupId);
    for (const groupId of cachedGroupIds(cachedAdminRecords, { relayUrl: currentRelayUrl })) {
      groupIds.add(groupId);
    }
    if (groupIds.size === 0 || Object.keys(combinedListEvents).length === 0) return [];
    const seen = new Set<string>();
    const warnings: GroupMigrationWarning[] = [];
    for (const groupId of groupIds) {
      const groupAdmins = new Set<string>();
      const liveAdmins = getOwnRecordValue(store.admins, groupId);
      for (const admin of liveAdmins?.admins ?? []) groupAdmins.add(admin.pubkey);
      for (const admin of cachedAdminsForGroup(cachedAdminRecords, groupId, currentRelayUrl)) {
        groupAdmins.add(admin);
      }
      const sources: GroupListSourceEvent[] = [];
      for (const [pubkey, event] of Object.entries(combinedListEvents)) {
        const role: GroupListSourceEvent['role'] = normalizedUser && pubkey === normalizedUser
          ? 'self'
          : groupAdmins.has(pubkey)
            ? 'admin'
            : friendSet.has(pubkey)
              ? 'friend'
              : 'unknown';
        if (role === 'unknown') continue;
        sources.push({ event, pubkey, role });
      }
      if (sources.length === 0) continue;
      for (const warning of detectGroupMigrationWarnings({ groupId, currentRelayUrl, sources })) {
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
    outboxListEventsByAuthor,
    cachedAdminRecords,
    groups,
    selectedGroupId,
    myGroupList,
    friendPubkeys,
    normalizedUser,
    currentRelayUrl,
  ]);

  const selectedMetadata = selectedGroupId ? getOwnRecordValue(store.metadata, selectedGroupId) : undefined;
  const selectedAdmins = selectedGroupId ? getOwnRecordValue(store.admins, selectedGroupId) : undefined;
  const selectedMembers = selectedGroupId ? getOwnRecordValue(store.members, selectedGroupId) : undefined;
  const selectedRoles = selectedGroupId ? getOwnRecordValue(store.roles, selectedGroupId) : undefined;
  const selectedPins = selectedGroupId ? getOwnRecordValue(store.pins, selectedGroupId) : undefined;
  const selectedMessages = selectedGroupId ? getOwnRecordValue(store.messages, selectedGroupId) ?? [] : [];
  const membership: MembershipState = useMemo(() => {
    const events = selectedGroupId ? getOwnRecordValue(store.moderation, selectedGroupId) ?? [] : [];
    return getMembershipState(events, normalizedUser ?? '', selectedGroupId ?? undefined);
  }, [store.moderation, normalizedUser, selectedGroupId]);
  const isSelectedAdmin = isGroupAdmin(selectedAdmins ?? null, normalizedUser);
  const selectedSubgroups = selectedGroupId
    ? groupTree.byId.get(selectedGroupId)?.children ?? []
    : [];
  const effectiveConnection: RelayGroupConnectionStatus = normalizedRelay
    ? connectionForCurrentRelay
    : relayInputPresent
      ? 'invalid'
      : 'idle';
  const effectiveConnectionError = normalizedRelay
    ? (connectionRelayUrl === normalizedRelay ? connectionError : null)
    : relayInputPresent
      ? 'Relay URL must be an allowed wss:// relay'
      : null;

  return {
    relayUrl: normalizedRelay,
    relayError,
    connection: effectiveConnection,
    connectionError: effectiveConnectionError,
    relaySelfPubkey,
    relaySelfMismatch,
    relaySelfUnverified,
    expectedRelaySelfPubkey: normalizedExpectedSelf,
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
