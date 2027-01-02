import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { verifyEvent, type Filter, type Event } from 'nostr-tools';
import { getReadRelays, getLocalEvents, isRelayAllowed } from './useNostrPublish';
import { getMaxRelays } from '../lib/platform';
import { recordEvents, getCachedMatching } from '../lib/eventCache';
import { recordForCoordination } from '../lib/coordinationDetector';
import { answerRelayAuth } from '../lib/relayAuth';
import { parseEoseMessage } from '../lib/nip67';
import { parseProfileMetadata, PROFILE_STICKY_FIELDS } from '../lib/nip24';
import {
  STATUS_KIND,
  parseUserStatus,
  resolveActiveDisplayStatus,
  type UserStatus,
} from '../lib/nip38';

// ══════════════════════════════════════════════════════════════════
//  LOCAL EVENT MATCHING — merge locally published events into queries
// ══════════════════════════════════════════════════════════════════

/** Check if an event matches a single Nostr filter */
function eventMatchesFilter(event: Event, filter: Filter): boolean {
  if (filter.ids && !filter.ids.includes(event.id)) return false;
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  if (filter.since && event.created_at < filter.since) return false;
  if (filter.until && event.created_at > filter.until) return false;

  // Check tag filters (#t, #e, #p, #d, #a, etc.)
  for (const key of Object.keys(filter)) {
    if (key.startsWith('#') && key.length === 2) {
      const tagName = key[1];
      const filterValues = (filter as any)[key] as string[];
      if (filterValues && filterValues.length > 0) {
        const eventTagValues = event.tags
          .filter((t: string[]) => t[0] === tagName)
          .map((t: string[]) => t[1]);
        if (!filterValues.some(v => eventTagValues.includes(v))) return false;
      }
    }
  }

  return true;
}

/** Get local events matching any of the given filters.
 *
 *  "Local" now means two sources, both merged so a post seen anywhere in
 *  the app reliably appears wherever it belongs:
 *    1. Events this client PUBLISHED (own posts, instant optimistic UI).
 *    2. The persistent event cache — everything the app has RECEIVED from
 *       any relay/query (the Primal-style local DB), so notifications,
 *       threads, and the main feed stay consistent even when a post lives
 *       on a relay this particular view didn't query.
 */
function getMatchingLocalEvents(filters: Filter[]): Event[] {
  if (filters.length === 0) return [];
  const published = getLocalEvents().filter(event =>
    filters.some(filter => eventMatchesFilter(event, filter))
  );
  const cached = getCachedMatching(filters);
  if (published.length === 0) return cached;
  if (cached.length === 0) return published;
  return [...published, ...cached];
}

// ══════════════════════════════════════════════════════════════════
//  REPLACEABLE EVENT DEDUPLICATION
//
//  For replaceable (kind 0, 3, 10000-19999) and parameterized
//  replaceable (kind 30000-39999) events, only the NEWEST event per
//  author+kind (+ d-tag for param-replaceable) should be kept.
//  Without this, multiple versions of the same contact list (kind 3)
//  from different relays cause follow counts to jump around.
// ══════════════════════════════════════════════════════════════════

function isReplaceableKind(kind: number): boolean {
  return kind === 0 || kind === 3 || (kind >= 10000 && kind < 20000);
}

function isParamReplaceableKind(kind: number): boolean {
  return kind >= 30000 && kind < 40000;
}

/**
 * Deduplicate events, keeping only the newest version of replaceable events.
 * For regular events: deduplicate by event ID.
 * For replaceable events: keep newest per author+kind.
 * For param-replaceable events: keep newest per author+kind+d-tag.
 */
function deduplicateEvents(events: Event[]): Event[] {
  // First pass: for replaceable events, find the newest per key
  const replaceableNewest = new Map<string, Event>(); // key → newest event
  const replaceableEventIds = new Set<string>(); // all event IDs that are replaceable

  for (const ev of events) {
    if (isReplaceableKind(ev.kind)) {
      const key = `${ev.kind}:${ev.pubkey}`;
      replaceableEventIds.add(ev.id);
      const existing = replaceableNewest.get(key);
      if (!existing || ev.created_at > existing.created_at ||
          (ev.created_at === existing.created_at && ev.id < existing.id)) {
        replaceableNewest.set(key, ev);
      }
    } else if (isParamReplaceableKind(ev.kind)) {
      const dTag = ev.tags.find((t: string[]) => t[0] === 'd')?.[1] || '';
      const key = `${ev.kind}:${ev.pubkey}:${dTag}`;
      replaceableEventIds.add(ev.id);
      const existing = replaceableNewest.get(key);
      if (!existing || ev.created_at > existing.created_at ||
          (ev.created_at === existing.created_at && ev.id < existing.id)) {
        replaceableNewest.set(key, ev);
      }
    }
  }

  // Build set of winning replaceable event IDs
  const winnerIds = new Set<string>();
  for (const ev of replaceableNewest.values()) {
    winnerIds.add(ev.id);
  }

  // Second pass: filter — keep non-replaceable (dedupe by ID) + winning replaceable
  const seenIds = new Set<string>();
  return events.filter(ev => {
    if (seenIds.has(ev.id)) return false;
    seenIds.add(ev.id);
    // If it's a replaceable event, only keep the winner
    if (replaceableEventIds.has(ev.id)) {
      return winnerIds.has(ev.id);
    }
    return true;
  });
}

// ══════════════════════════════════════════════════════════════════
//  RELAY POOL — shared connections, O(1) routing, auto-reconnect
// ══════════════════════════════════════════════════════════════════

const pool: Map<string, WebSocket> = new Map();
const subHandlers: Map<string, (data: any) => void> = new Map();
const pendingReqs: Map<string, { filters: Filter[]; subId: string }[]> = new Map();
const activeSubFilters: Map<string, Filter[]> = new Map();
const relayFailCount: Map<string, number> = new Map();
const MAX_RELAY_FAILURES = 5;
let _nextId = 1;
let _preconnected = false;

function routeMessage(_url: string, raw: string, ws?: WebSocket) {
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data) || data.length < 2) return;
    if (ws && data[0] === 'AUTH' && typeof data[1] === 'string') {
      void answerRelayAuth(ws, _url, data[1]).then((ok) => {
        if (!ok || ws.readyState !== WebSocket.OPEN) return;
        for (const [subId, filters] of activeSubFilters) {
          try { ws.send(JSON.stringify(['REQ', subId, ...filters])); } catch {}
        }
      });
      return;
    }
    // Verify EVENT payloads before dispatch. Trust decisions downstream
    // (NIP-34 statuses, NIP-54 merge accept reactions, NIP-39 claims) rely
    // on event.pubkey, so unsigned or forged relay events must never reach
    // handlers. Also reject malformed field types that would crash handlers.
    if (data[0] === 'EVENT') {
      if (typeof data[1] !== 'string' || !data[2] || typeof data[2] !== 'object') return;
      const ev = data[2] as Event;
      if (
        typeof ev.id !== 'string'
        || typeof ev.pubkey !== 'string'
        || typeof ev.sig !== 'string'
        || typeof ev.created_at !== 'number'
        || typeof ev.kind !== 'number'
        || !Array.isArray(ev.tags)
        || typeof ev.content !== 'string'
      ) {
        return;
      }
      let valid = false;
      try {
        valid = verifyEvent(ev);
      } catch {
        valid = false;
      }
      if (!valid) return;
    }
    subHandlers.get(data[1])?.(data);
  } catch {}
}

function connectRelay(url: string): WebSocket | null {
  if (!isRelayAllowed(url)) return null;
  const existing = pool.get(url);
  if (existing && existing.readyState <= 1) return existing;
  // Skip relays that have failed too many times
  const failures = relayFailCount.get(url) || 0;
  if (failures >= MAX_RELAY_FAILURES) return null;
  try {
    const ws = new WebSocket(url);
    pool.set(url, ws);
    ws.onmessage = (e) => routeMessage(url, e.data, ws);
    ws.onopen = () => {
      relayFailCount.set(url, 0); // Reset on successful connection
      const pending = pendingReqs.get(url);
      if (pending) {
        pending.forEach(({ filters, subId }) => {
          try { ws.send(JSON.stringify(['REQ', subId, ...filters])); } catch {}
        });
        pendingReqs.delete(url);
      }
    };
    ws.onclose = () => {
      pool.delete(url);
      const fails = (relayFailCount.get(url) || 0) + 1;
      relayFailCount.set(url, fails);
      if (fails < MAX_RELAY_FAILURES) {
        const delay = Math.min(3000 * Math.pow(2, fails - 1), 60000); // Exponential backoff, max 60s
        setTimeout(() => { if (!pool.has(url)) connectRelay(url); }, delay);
      }
    };
    ws.onerror = () => {};
    return ws;
  } catch { return null; }
}

export function preconnectRelays() {
  if (_preconnected) return;
  _preconnected = true;
  const max = getMaxRelays();
  getReadRelays().slice(0, Math.min(3, max)).forEach(connectRelay);
}

/**
 * Force-reconnect the relay pool.
 *
 * iOS PWAs (and mobile browsers backgrounded for a while) get fully
 * suspended: the OS silently kills all WebSocket connections while the app
 * is off-screen. Unlike a fresh page load, resuming the app does NOT
 * re-open those sockets — the pool still holds dead/closing handles, so the
 * next query sends REQs into the void and nothing ever comes back (the
 * telltale `Closed … 1005` + subscription `Timeout` pattern).
 *
 * Call this when the app returns to the foreground. It drops any socket that
 * isn't cleanly OPEN, clears the failure backoff so previously-timed-out
 * relays get another chance, and re-establishes the base connections so
 * subsequent refetches actually reach a live relay.
 */
export function reconnectRelays() {
  // Clear the exponential-backoff counters — a suspended app that comes back
  // to network should not be punished for sockets the OS killed.
  relayFailCount.clear();

  // Drop every socket that isn't cleanly OPEN. Closing them here also cancels
  // any pending reconnect timers implicitly, since onclose re-checks the pool.
  pool.forEach((ws, url) => {
    if (ws.readyState !== WebSocket.OPEN) {
      try { ws.close(); } catch { /* ignore */ }
      pool.delete(url);
    }
  });

  // Re-open the base relay set so the next query has live connections.
  const max = getMaxRelays();
  getReadRelays().slice(0, Math.min(3, max)).forEach(connectRelay);
}

function sendReq(url: string, subId: string, filters: Filter[]) {
  activeSubFilters.set(subId, filters);
  const ws = connectRelay(url);
  if (!ws) return;
  if (ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(['REQ', subId, ...filters])); } catch {}
  } else {
    if (!pendingReqs.has(url)) pendingReqs.set(url, []);
    pendingReqs.get(url)!.push({ filters, subId });
  }
}

function closeSub(subId: string) {
  subHandlers.delete(subId);
  activeSubFilters.delete(subId);
  pool.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(['CLOSE', subId])); } catch {}
    }
  });
}

// ══════════════════════════════════════════════════════════════════
//  QUERY CACHE — instant navigations
// ══════════════════════════════════════════════════════════════════

const queryCache: Map<string, Event[]> = new Map();
const cacheTimes: Map<string, number> = new Map();
// 5 minutes — must survive typical back/forward navigation round-trips.
// Previous 60s was too short: user scrolls feed → clicks post → reads it
// for 60s+ → hits back → cache expired → empty feed → scroll restoration fails.
const CACHE_TTL = 5 * 60 * 1000;

function getCached(key: string): Event[] | null {
  const time = cacheTimes.get(key);
  if (!time || Date.now() - time > CACHE_TTL) return null;
  return queryCache.get(key) || null;
}
function setCache(key: string, events: Event[]) {
  queryCache.set(key, events);
  cacheTimes.set(key, Date.now());
}

// ══════════════════════════════════════════════════════════════════
//  Relay set selection
//
//  Picks which relays a query subscribes to, honoring the Data Saver
//  budget (getMaxRelays()) WITHOUT ever evicting the home relay.
//
//  Bug this fixes: the old code placed extraRelays first and then sliced
//  the whole list to maxRelays. Under Data Saver (budget 2) that dropped
//  the first read relay, so profile timelines queried only outbox/fallback
//  relays and appeared empty. We keep the first read relay, then spend the
//  remaining budget on extras (outbox coverage) and the rest of the base
//  relays. Relay diversity and the Data Saver cap are both preserved.
// ══════════════════════════════════════════════════════════════════

function selectRelays(allRelays: boolean, extraRelays?: string[]): string[] {
  const maxRelays = getMaxRelays();
  const base = allRelays ? getReadRelays() : getReadRelays().slice(0, 3);

  if (!extraRelays?.length) {
    return base.slice(0, maxRelays);
  }

  // The first read relay is reserved so it survives even the 2-relay Data
  // Saver cap.
  const home = base[0];
  const result: string[] = [];
  const seen = new Set<string>();
  const push = (url: string | undefined) => {
    if (!url || seen.has(url) || result.length >= maxRelays) return;
    seen.add(url);
    result.push(url);
  };

  push(home);                       // 1. always keep the home relay
  for (const r of extraRelays) push(r); // 2. author outbox / fallback relays
  for (const r of base) push(r);    // 3. remaining configured read relays
  return result;
}

// ══════════════════════════════════════════════════════════════════
//  useNostrQuery — zero-flicker, cache-first
// ══════════════════════════════════════════════════════════════════

interface UseNostrQueryOptions {
  filters: Filter[];
  enabled?: boolean;
  dedupe?: boolean;
  allRelays?: boolean;
  /** Additional relay URLs to query alongside the user's configured relays.
   *  Useful for specialized relays (e.g. video-optimized relays for clips). */
  extraRelays?: string[];
}

export function useNostrQuery({ filters, enabled = true, dedupe = true, allRelays = false, extraRelays }: UseNostrQueryOptions) {
  // Stable filter key — only recompute when filters actually change
  const filtersJson = JSON.stringify(filters);
  const filterKey = useMemo(() => {
    if (!enabled || filters.length === 0) return '';
    return filtersJson;
  }, [enabled, filtersJson]);

  // A stable key for the extra relays. The subscription must re-open when
  // these arrive late (e.g. a profile's NIP-65 write relays resolve after the
  // first query), so it's part of the subscription effect's deps below. It is
  // deliberately NOT part of filterKey (the cache key): the same filter yields
  // the same events regardless of which relays answered, so results from the
  // base relays and the extra relays should share one cache entry.
  const extraRelaysKey = useMemo(
    () => (extraRelays && extraRelays.length ? [...extraRelays].sort().join(',') : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [extraRelays?.join(',')],
  );

  const cached = filterKey ? getCached(filterKey) : null;
  // Seed with local events matching the filters so own posts appear instantly
  const initialLocalEvents = useMemo(() => {
    if (!filterKey || filters.length === 0) return [];
    return getMatchingLocalEvents(filters);
  }, [filterKey]);
  const [events, setEvents] = useState<Event[]>(() => {
    // Merge cache + local events so own posts always appear
    const base = cached || [];
    const local = initialLocalEvents;
    if (local.length === 0) return base;
    const merged = [...base, ...local];
    merged.sort((a, b) => b.created_at - a.created_at);
    return deduplicateEvents(merged);
  });
  const [loading, setLoading] = useState(!cached && initialLocalEvents.length === 0 && !!filterKey);
  const [hasMore, setHasMore] = useState(false);

  const seenIds = useRef(new Set<string>());
  const pendingBatch = useRef<Event[]>([]);
  const batchTimer = useRef<any>(null);
  const subIdRef = useRef('');
  const doneRef = useRef(!!cached);
  const mountedRef = useRef(true);
  const prevFilterKeyRef = useRef(filterKey);
  const prevExtraRelaysKeyRef = useRef(extraRelaysKey);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const flush = useCallback(() => {
    if (!mountedRef.current || pendingBatch.current.length === 0) return;
    const batch = pendingBatch.current;
    pendingBatch.current = [];

    // Persist everything we received so it's available to every other
    // view (feed, thread, notifications) and survives reload.
    recordEvents(batch);
    // Feed the coordination detector so repeated promo/link blasts across
    // many authors can be recognized (Phase B spam signal).
    recordForCoordination(batch);

    setEvents(prev => {
      const all = [...prev, ...batch];
      all.sort((a, b) => b.created_at - a.created_at);
      if (!dedupe) { if (filterKey) setCache(filterKey, all); return all; }
      // Deduplicate by event ID + replaceable event semantics (newest per author+kind)
      const result = deduplicateEvents(all);
      if (filterKey) setCache(filterKey, result);
      return result;
    });
  }, [dedupe, filterKey]);

  // Main subscription effect
  useEffect(() => {
    preconnectRelays();

    // Clean up previous
    if (subIdRef.current) closeSub(subIdRef.current);
    if (batchTimer.current) { clearTimeout(batchTimer.current); batchTimer.current = null; }

    if (!filterKey) {
      if (events.length > 0) setEvents([]);
      setLoading(false);
      prevFilterKeyRef.current = filterKey;
      return;
    }

    // Only reset events when the filter ACTUALLY CHANGED to a different query
    // This prevents flickering when the same query re-runs
    const filterChanged = prevFilterKeyRef.current !== filterKey;
    prevFilterKeyRef.current = filterKey;

    // Did the extra relays change since the last run? When they do (e.g. a
    // profile's NIP-65 write relays resolved after the first query), we must
    // actually open a subscription to those new relays — so we bypass the
    // cache-only fast path below, which would otherwise short-circuit and
    // never contact the newly-known relays, leaving the profile blank.
    const extraRelaysChanged = prevExtraRelaysKeyRef.current !== extraRelaysKey;
    prevExtraRelaysKeyRef.current = extraRelaysKey;

    // ── Cache-only fast path ────────────────────────────────────
    // If the cache is fresh, serve from cache and SKIP the relay
    // subscription entirely. This prevents the thundering herd of
    // CLOSE+REQ messages when navigating between pages (e.g. clicking
    // Home closes all WebSocket subs and reconnects to ALL relays).
    // The data is already in memory — no need to re-query relays.
    const freshCache = getCached(filterKey);
    if (freshCache && freshCache.length > 0 && !extraRelaysChanged) {
      // Always merge local events into cache — even when filter hasn't changed.
      // This is critical for features like boost: the boost event is stored
      // locally via useNostrPublish, but if the cache-fast-path skips merging,
      // the boost won't appear in the feed until the cache expires (5 min).
      const localMatches = getMatchingLocalEvents(filters);
      const fresh = [...freshCache, ...localMatches];
      fresh.sort((a, b) => b.created_at - a.created_at);
      // Deduplicate by ID + replaceable event semantics (newest per author+kind)
      const deduped = deduplicateEvents(fresh);
      seenIds.current.clear();
      // Only update state if the events actually changed (avoid infinite re-render loops)
      if (filterChanged || deduped.length !== events.length || deduped.some((e, i) => e.id !== events[i]?.id)) {
        setEvents(deduped);
      }
      deduped.forEach((e: Event) => seenIds.current.add(e.id));
      setLoading(false);
      doneRef.current = true;
      // No relay subscription opened — no cleanup needed
      subIdRef.current = '';
      return;
    }

    if (filterChanged) {
      // Different query without fresh cache — need relay data
      const localMatches = getMatchingLocalEvents(filters);
      seenIds.current.clear();
      if (localMatches.length > 0) {
        localMatches.sort((a, b) => b.created_at - a.created_at);
        const deduped = deduplicateEvents(localMatches);
        setEvents(deduped);
        deduped.forEach((e: Event) => seenIds.current.add(e.id));
      } else {
        setEvents([]);
      }
      // Show loading spinner since we have no cache
      setLoading(true);
    } else {
      // Same query re-running with no cache — refresh from relays
      // Pre-seed seen IDs from current events to avoid duplicates
      seenIds.current.clear();
      events.forEach(e => seenIds.current.add(e.id));
    }

    pendingBatch.current = [];
    doneRef.current = false;

    // Home relay is never evicted by the Data Saver cap (see selectRelays).
    const relays = selectRelays(allRelays, extraRelays);
    const subId = 'q' + (_nextId++);
    subIdRef.current = subId;
    let eoseReceived = false;

    subHandlers.set(subId, (data: any) => {
      if (!mountedRef.current) return;
      if (data[0] === 'EVENT' && data[1] === subId) {
        const event = data[2] as Event;
        if (dedupe && seenIds.current.has(event.id)) return;
        seenIds.current.add(event.id);
        pendingBatch.current.push(event);
        if (!batchTimer.current) {
          batchTimer.current = setTimeout(() => { batchTimer.current = null; flush(); }, 50);
        }
      } else if (data[0] === 'EOSE' && data[1] === subId) {
        // NIP-67: "more" tells us pagination would find older events,
        // "finish" confirms completeness. Missing hints keep the legacy path.
        const eose = parseEoseMessage(data);
        if (eose?.hints.more) setHasMore(true);
        else if (eose?.hints.finish) setHasMore(false);
        if (!eoseReceived) {
          eoseReceived = true;
          doneRef.current = true;
          if (batchTimer.current) { clearTimeout(batchTimer.current); batchTimer.current = null; }
          flush();
          setLoading(false);
        }
      }
    });

    relays.forEach(url => sendReq(url, subId, filters));

    // Safety timeout — only fires when NO relay sends EOSE (all slow/dead).
    // Loading normally clears on the first relay's EOSE (see handler above),
    // and events keep streaming in via flush() even after this fires, so a
    // shorter timeout just stops the spinner sooner in the degraded case
    // without dropping any late-arriving events. 5s felt like a hang; 2.5s
    // is still generous for a healthy relay to answer.
    const safetyTimer = setTimeout(() => {
      if (!doneRef.current && mountedRef.current) {
        doneRef.current = true;
        flush();
        setLoading(false);
      }
    }, 2500);

    return () => {
      closeSub(subId);
      clearTimeout(safetyTimer);
      if (batchTimer.current) { clearTimeout(batchTimer.current); batchTimer.current = null; }
    };
    // extraRelaysKey is included so the subscription re-opens when extra relays
    // arrive late (e.g. a profile's write relays), without changing filterKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, extraRelaysKey]); // Re-run when the filter OR the extra relays change

  const refetch = useCallback(() => {
    // Force clear cache for this key and re-trigger
    if (filterKey) {
      queryCache.delete(filterKey);
      cacheTimes.delete(filterKey);
    }
    // Keep existing events visible while refetching (no flash of empty)
    // Seed seen IDs from current events + local events
    seenIds.current.clear();
    pendingBatch.current = [];
    doneRef.current = false;

    const localMatches = getMatchingLocalEvents(filters);
    // Merge current events with local matches so nothing disappears
    setEvents(prev => {
      const merged = [...prev, ...localMatches];
      // Deduplicate by ID + replaceable event semantics (newest per author+kind)
      const deduped = deduplicateEvents(merged);
      deduped.forEach(e => seenIds.current.add(e.id));
      return deduped;
    });
    setLoading(true);

    if (!filterKey) return;

    if (subIdRef.current) closeSub(subIdRef.current);
    const relays = selectRelays(allRelays, extraRelays);
    const subId = 'q' + (_nextId++);
    subIdRef.current = subId;
    let eoseReceived = false;

    subHandlers.set(subId, (data: any) => {
      if (!mountedRef.current) return;
      if (data[0] === 'EVENT' && data[1] === subId) {
        const event = data[2] as Event;
        if (dedupe && seenIds.current.has(event.id)) return;
        seenIds.current.add(event.id);
        pendingBatch.current.push(event);
        if (!batchTimer.current) {
          batchTimer.current = setTimeout(() => { batchTimer.current = null; flush(); }, 50);
        }
      } else if (data[0] === 'EOSE' && data[1] === subId) {
        const eose = parseEoseMessage(data);
        if (eose?.hints.more) setHasMore(true);
        else if (eose?.hints.finish) setHasMore(false);
        if (!eoseReceived) {
          eoseReceived = true;
          if (batchTimer.current) { clearTimeout(batchTimer.current); batchTimer.current = null; }
          flush();
          setLoading(false);
        }
      }
    });

    relays.forEach(url => sendReq(url, subId, filters));
  }, [filterKey, dedupe, flush, filters]);

  return { events, loading, refetch, hasMore };
}

// ══════════════════════════════════════════════════════════════════
//  PROFILE BATCHING — single REQ for multiple pubkeys
//  + localStorage persistence for instant load on revisit
// ══════════════════════════════════════════════════════════════════

const PROFILE_STORE_KEY = 'bchnostr:profiles';
const PROFILE_STALE_MS = 60 * 60 * 1000; // 1 hour — re-fetch in background after this
const PROFILE_MAX_STORED = 500; // Keep top 500 most-recently-seen profiles

// ── Persist helpers ───────────────────────────────────────────────

function loadStoredProfiles(): Map<string, any> {
  try {
    const raw = localStorage.getItem(PROFILE_STORE_KEY);
    if (!raw) return new Map();
    const obj = JSON.parse(raw) as Record<string, unknown>;
    return new Map(Object.entries(obj).map(([pubkey, value]) => {
      if (value === null) return [pubkey, null] as const;
      const parsed = parseProfileMetadata(value);
      return [pubkey, parsed ?? value] as const;
    }));
  } catch {
    return new Map();
  }
}

function saveProfileToStore(pubkey: string, profile: any) {
  try {
    const raw = localStorage.getItem(PROFILE_STORE_KEY);
    const obj: Record<string, any> = raw ? JSON.parse(raw) : {};
    obj[pubkey] = profile;

    // Prune to MAX_STORED entries — remove oldest by _savedAt
    const entries = Object.entries(obj);
    if (entries.length > PROFILE_MAX_STORED) {
      entries.sort((a, b) => (b[1]?._savedAt || 0) - (a[1]?._savedAt || 0));
      const pruned = Object.fromEntries(entries.slice(0, PROFILE_MAX_STORED));
      localStorage.setItem(PROFILE_STORE_KEY, JSON.stringify(pruned));
    } else {
      localStorage.setItem(PROFILE_STORE_KEY, JSON.stringify(obj));
    }
  } catch {}
}

// Identity fields that are expensive to lose: a newer kind 0 that blanks
// or omits them should not erase a previously-known good value, because
// some clients re-publish partial profiles. `next` is mutated in place.
function mergeProfileIdentityFields(next: any, prev: any): void {
  if (!prev || typeof prev !== 'object') return;
  for (const field of PROFILE_STICKY_FIELDS) {
    const fresh = next[field];
    const isBlank = fresh === undefined || fresh === null
      || (typeof fresh === 'string' && fresh.trim() === '');
    const prevVal = prev[field];
    const prevUsable = typeof prevVal === 'string' && prevVal.trim() !== '';
    if (isBlank && prevUsable) next[field] = prevVal;
  }
}

// ── Seed the in-memory cache from localStorage immediately ────────
// This runs at module load time so profiles are available before
// any React component renders — no relay round-trip needed.
const profileCache: Map<string, any> = loadStoredProfiles();

const profilePending: Set<string> = new Set();
const profileCallbacks: Map<string, Set<(p: any) => void>> = new Map();
let profileBatchTimer: any = null;
const profileBatchQueue: string[] = [];

function flushProfileBatch() {
  if (profileBatchQueue.length === 0) return;
  const pubkeys = [...new Set(profileBatchQueue)];
  profileBatchQueue.length = 0;

  const subId = 'p' + (_nextId++);
  const relays = getReadRelays().slice(0, 3);

  subHandlers.set(subId, (data: any) => {
    if (data[0] === 'EVENT' && data[1] === subId) {
      try {
        const event = data[2];
        // Only update if newer than what we have
        const existing = profileCache.get(event.pubkey);
        if (existing && existing._ts && existing._ts > event.created_at) return;

        const parsed = parseProfileMetadata(event.content);
        if (!parsed) return;
        parsed._ts = event.created_at;
        parsed._savedAt = Date.now();
        // Some clients re-publish a kind 0 that blanks fields they don't
        // manage (e.g. name/display_name/nip05 come back as ""). The event
        // is newer, so it legitimately wins — but a newer profile that
        // simply DROPPED a field shouldn't erase what we already knew. For
        // display-critical fields, keep the last non-empty value when the
        // fresh event leaves it blank. Explicitly-set values always win.
        mergeProfileIdentityFields(parsed, existing);
        profileCache.set(event.pubkey, parsed);
        // Persist to localStorage so next page load is instant
        saveProfileToStore(event.pubkey, parsed);

        profilePending.delete(event.pubkey);
        profileCallbacks.get(event.pubkey)?.forEach(cb => cb(parsed));
        profileCallbacks.delete(event.pubkey);
      } catch {}
    } else if (data[0] === 'EOSE' && data[1] === subId) {
      // For any pubkey we didn't receive a profile for, mark as null
      // so we don't keep re-requesting on every render
      pubkeys.forEach(pk => {
        if (!profileCache.has(pk)) {
          profileCache.set(pk, null);
        }
        profilePending.delete(pk);
        profileCallbacks.get(pk)?.forEach(cb => cb(profileCache.get(pk) ?? null));
        profileCallbacks.delete(pk);
      });
      setTimeout(() => closeSub(subId), 2000);
    }
  });

  relays.forEach(url => sendReq(url, subId, [{ kinds: [0], authors: pubkeys, limit: pubkeys.length * 2 }]));
}

function requestProfile(pubkey: string, callback: (p: any) => void) {
  const cached = profileCache.get(pubkey);

  if (cached !== undefined) {
    // Serve from cache immediately
    callback(cached);

    // Stale-while-revalidate: if cached but old, re-fetch silently in background
    const savedAt = cached?._savedAt || 0;
    const isStale = Date.now() - savedAt > PROFILE_STALE_MS;
    if (isStale && cached !== null && !profilePending.has(pubkey)) {
      // Register callback so the component gets the fresh data when it arrives
      if (!profileCallbacks.has(pubkey)) profileCallbacks.set(pubkey, new Set());
      profileCallbacks.get(pubkey)!.add(callback);

      profilePending.add(pubkey);
      profileBatchQueue.push(pubkey);
      if (!profileBatchTimer) {
        profileBatchTimer = setTimeout(() => { profileBatchTimer = null; flushProfileBatch(); }, 10);
      }
    }
    return;
  }

  // Not in cache — add to batch
  if (!profileCallbacks.has(pubkey)) profileCallbacks.set(pubkey, new Set());
  profileCallbacks.get(pubkey)!.add(callback);

  if (profilePending.has(pubkey)) return;

  profilePending.add(pubkey);
  profileBatchQueue.push(pubkey);
  if (!profileBatchTimer) {
    // Fire quickly — 10ms debounce collects burst of simultaneous requests
    profileBatchTimer = setTimeout(() => { profileBatchTimer = null; flushProfileBatch(); }, 10);
  }
}

/** Invalidate a cached profile so it gets re-fetched */
export function invalidateProfileCache(pubkey: string) {
  profileCache.delete(pubkey);
  profilePending.delete(pubkey);
  // Also clear from localStorage
  try {
    const raw = localStorage.getItem(PROFILE_STORE_KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      delete obj[pubkey];
      localStorage.setItem(PROFILE_STORE_KEY, JSON.stringify(obj));
    }
  } catch {}
}

/**
 * Fetch a user's profile (kind 0) from relays — returns a Promise.
 * Uses the same internal cache + batch system. Safe to call multiple times.
 */
/** Synchronous profile lookup from cache. Returns null if not cached yet. */
export function getCachedProfile(pubkey: string): any | null {
  return profileCache.get(pubkey) ?? null;
}

/** Search the profile cache by display_name, name, or nip05 username.
 *  Returns { pubkey, profile } or null if not found.
 *  Case-insensitive. Prefers exact match on name, then nip05 local part. */
export function findProfileByName(query: string): { pubkey: string; profile: any } | null {
  if (!query) return null;
  const q = query.toLowerCase();
  let best: { pubkey: string; profile: any } | null = null;

  for (const [pk, p] of profileCache.entries()) {
    if (!p) continue;
    const name = (p.name || '').toLowerCase();
    const displayName = (p.display_name || '').toLowerCase();
    const nip05 = (p.nip05 || '').toLowerCase();
    const nip05Local = nip05.split('@')[0] || '';

    // Exact match on name or display_name — return immediately
    if (name === q || displayName === q) return { pubkey: pk, profile: p };
    // Exact match on nip05 local part (e.g. "bob" matches "bob@example.com")
    if (nip05Local === q && !best) best = { pubkey: pk, profile: p };
  }
  return best;
}

export function fetchProfile(pubkey: string): Promise<any> {
  // Instant cache hit
  const cached = profileCache.get(pubkey);
  if (cached !== undefined) return Promise.resolve(cached);

  return new Promise((resolve) => {
    requestProfile(pubkey, (profile) => resolve(profile));
    // Safety timeout — don't hang forever
    setTimeout(() => resolve(null), 10000);
  });
}

export function useNostrProfile(pubkey: string | undefined) {
  const [profile, setProfile] = useState<any>(() => {
    if (!pubkey) return null;
    const cached = profileCache.get(pubkey);
    return cached !== undefined ? cached : null;
  });

  useEffect(() => {
    if (!pubkey) return;

    // Always register via requestProfile so we get both:
    // 1. Instant cache hit (callback fires immediately with cached data)
    // 2. Stale-while-revalidate updates (callback fires again with fresh data)
    let cancelled = false;
    requestProfile(pubkey, (p) => {
      if (!cancelled) setProfile(p);
    });

    return () => { cancelled = true; };
  }, [pubkey]);

  return { profile, loading: profile === null && !!pubkey };
}

// ══════════════════════════════════════════════════════════════════
//  USER STATUS CACHE — NIP-38 kind 30315, batched across cards
//
//  PostCard renders once per feed item, so a per-card relay subscription
//  would open dozens of REQs for the same handful of authors. Requests are
//  debounced into one REQ per relay, served from a localStorage-backed
//  cache, and subscribers are notified when fresh events arrive.
// ══════════════════════════════════════════════════════════════════

const STATUS_STORE_KEY = 'bchnostr:statuses';
const STATUS_STALE_MS = 5 * 60 * 1000;
const STATUS_MAX_STORED = 300;

interface StatusCacheEntry {
  byType: Map<string, UserStatus>;
  savedAt: number;
}

function loadStoredStatuses(): Map<string, StatusCacheEntry> {
  const result = new Map<string, StatusCacheEntry>();
  try {
    const raw = localStorage.getItem(STATUS_STORE_KEY);
    if (!raw) return result;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    for (const [pubkey, value] of Object.entries(obj)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const record = value as { byType?: unknown; savedAt?: unknown };
      const byType = new Map<string, UserStatus>();
      if (record.byType && typeof record.byType === 'object' && !Array.isArray(record.byType)) {
        for (const [type, status] of Object.entries(record.byType as Record<string, unknown>)) {
          if (!status || typeof status !== 'object' || Array.isArray(status)) continue;
          const entry = status as Record<string, unknown>;
          if (typeof entry.content !== 'string' || typeof entry.createdAt !== 'number') continue;
          const emojiTags: string[][] = Array.isArray(entry.emojiTags)
            ? entry.emojiTags.filter(
                (tag): tag is string[] => Array.isArray(tag) && tag.every((cell) => typeof cell === 'string'),
              )
            : [];
          byType.set(type, {
            type: typeof entry.type === 'string' ? entry.type : type,
            content: entry.content,
            ...(typeof entry.url === 'string' ? { url: entry.url } : {}),
            ...(typeof entry.expiration === 'number' ? { expiration: entry.expiration } : {}),
            emojiTags,
            createdAt: entry.createdAt,
            ...(typeof entry.eventId === 'string' ? { eventId: entry.eventId } : {}),
            ...(typeof entry.pubkey === 'string' ? { pubkey: entry.pubkey } : {}),
          });
        }
      }
      result.set(pubkey, {
        byType,
        savedAt: typeof record.savedAt === 'number' ? record.savedAt : 0,
      });
    }
  } catch {
    /* ignore malformed storage */
  }
  return result;
}

const statusCache: Map<string, StatusCacheEntry> = loadStoredStatuses();
const statusPending = new Set<string>();
const statusBatchQueue: string[] = [];
let statusBatchTimer: ReturnType<typeof setTimeout> | null = null;
const statusSubscribers: Map<string, Set<() => void>> = new Map();

function pruneStatusCache(): void {
  if (statusCache.size <= STATUS_MAX_STORED) return;
  const keep = new Set(
    [...statusCache.entries()]
      .sort((a, b) => b[1].savedAt - a[1].savedAt)
      .slice(0, STATUS_MAX_STORED)
      .map(([pubkey]) => pubkey),
  );
  for (const pubkey of statusCache.keys()) {
    if (!keep.has(pubkey) && !statusSubscribers.has(pubkey)) statusCache.delete(pubkey);
  }
}

function saveStatusStore(): void {
  try {
    pruneStatusCache();
    const entries = [...statusCache.entries()]
      .sort((a, b) => b[1].savedAt - a[1].savedAt)
      .slice(0, STATUS_MAX_STORED);
    const obj: Record<string, { savedAt: number; byType: Record<string, UserStatus> }> = {};
    for (const [pubkey, entry] of entries) {
      obj[pubkey] = { savedAt: entry.savedAt, byType: Object.fromEntries(entry.byType) };
    }
    localStorage.setItem(STATUS_STORE_KEY, JSON.stringify(obj));
  } catch {
    /* ignore quota errors */
  }
}

function getOrCreateStatusEntry(pubkey: string): StatusCacheEntry {
  let entry = statusCache.get(pubkey);
  if (!entry) {
    entry = { byType: new Map(), savedAt: 0 };
    statusCache.set(pubkey, entry);
    pruneStatusCache();
  }
  return entry;
}

function applyStatusEventToCache(pubkey: string, event: Event): void {
  const parsed = parseUserStatus(event);
  if (!parsed || parsed.pubkey !== pubkey) return;
  const entry = getOrCreateStatusEntry(pubkey);
  const existing = entry.byType.get(parsed.type);
  let replace = !existing;
  if (existing) {
    if (parsed.createdAt !== existing.createdAt) {
      replace = parsed.createdAt > existing.createdAt;
    } else {
      const parsedId = parsed.eventId ?? '';
      const existingId = existing.eventId ?? '';
      if (parsedId && existingId) replace = parsedId < existingId;
      else if (parsedId && !existingId) replace = true;
    }
  }
  if (replace) {
    entry.byType.set(parsed.type, parsed);
  }
}

function notifyStatusSubscribers(pubkey: string): void {
  statusSubscribers.get(pubkey)?.forEach((callback) => {
    try {
      callback();
    } catch {
      /* ignore subscriber failures */
    }
  });
}

/** Synchronous cached active status for a pubkey (newest across d types). */
export function getCachedUserStatus(pubkey: string): UserStatus | null {
  const entry = statusCache.get(pubkey);
  if (!entry) return null;
  return resolveActiveDisplayStatus(entry.byType.values());
}

function flushStatusBatch(): void {
  if (statusBatchQueue.length === 0) return;
  const pubkeys = [...new Set(statusBatchQueue)];
  statusBatchQueue.length = 0;

  const subId = 's' + (_nextId++);
  const relays = getReadRelays().slice(0, 3);
  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    const now = Date.now();
    for (const pubkey of pubkeys) {
      const entry = getOrCreateStatusEntry(pubkey);
      entry.savedAt = now;
      statusPending.delete(pubkey);
    }
    saveStatusStore();
    for (const pubkey of pubkeys) notifyStatusSubscribers(pubkey);
    setTimeout(() => closeSub(subId), 2000);
  };

  subHandlers.set(subId, (data: unknown) => {
    if (!Array.isArray(data)) return;
    if (data[0] === 'EVENT' && data[1] === subId) {
      const event = data[2] as Event;
      if (
        event
        && event.kind === STATUS_KIND
        && typeof event.pubkey === 'string'
        && pubkeys.includes(event.pubkey)
      ) {
        applyStatusEventToCache(event.pubkey, event);
      }
    } else if (data[0] === 'EOSE' && data[1] === subId) {
      finish();
    }
  });

  relays.forEach((url) => {
    sendReq(url, subId, [{
      kinds: [STATUS_KIND],
      authors: pubkeys,
      limit: Math.min(pubkeys.length * 8, 500),
    }]);
  });

  setTimeout(() => {
    const wasFinished = finished;
    finish();
    if (!wasFinished) closeSub(subId);
  }, 2500);
}

function requestUserStatus(pubkey: string): void {
  if (!pubkey) return;
  for (const event of getLocalEvents()) {
    if (event.kind === STATUS_KIND && event.pubkey === pubkey) {
      applyStatusEventToCache(pubkey, event);
    }
  }
  const entry = statusCache.get(pubkey);
  if (entry && Date.now() - entry.savedAt < STATUS_STALE_MS) return;
  if (statusPending.has(pubkey)) return;
  statusPending.add(pubkey);
  statusBatchQueue.push(pubkey);
  if (!statusBatchTimer) {
    statusBatchTimer = setTimeout(() => {
      statusBatchTimer = null;
      flushStatusBatch();
    }, 20);
  }
}

/** Subscribe to cache updates for one pubkey. Returns an unsubscribe function. */
export function subscribeUserStatus(pubkey: string, callback: () => void): () => void {
  if (!pubkey) return () => {};
  let subscribers = statusSubscribers.get(pubkey);
  if (!subscribers) {
    subscribers = new Set();
    statusSubscribers.set(pubkey, subscribers);
  }
  subscribers.add(callback);
  return () => {
    const current = statusSubscribers.get(pubkey);
    if (!current) return;
    current.delete(callback);
    if (current.size === 0) statusSubscribers.delete(pubkey);
  };
}

/** Update the cache immediately after publishing a kind 30315 event. */
export function notifyUserStatusPublished(pubkey: string, event: Event): void {
  applyStatusEventToCache(pubkey, event);
  const entry = getOrCreateStatusEntry(pubkey);
  entry.savedAt = Date.now();
  saveStatusStore();
  notifyStatusSubscribers(pubkey);
}

export function invalidateUserStatusCache(pubkey: string): void {
  statusCache.delete(pubkey);
  statusPending.delete(pubkey);
  saveStatusStore();
  notifyStatusSubscribers(pubkey);
}

export function useUserStatus(pubkey: string | undefined) {
  const pubkeyValue = pubkey ?? '';
  // The cache is an external store; a version bump re-renders on updates and
  // the expiry timer re-renders once when the active status lapses.
  const [, setVersion] = useState(0);
  const [expiryTick, setExpiryTick] = useState(0);

  useEffect(() => {
    if (!pubkeyValue) return;
    const unsubscribe = subscribeUserStatus(pubkeyValue, () => {
      setVersion((version) => version + 1);
    });
    requestUserStatus(pubkeyValue);
    return unsubscribe;
  }, [pubkeyValue]);

  const status = pubkeyValue ? getCachedUserStatus(pubkeyValue) : null;
  const loading = !!pubkeyValue && !statusCache.has(pubkeyValue);

  const expiration = status?.expiration;
  useEffect(() => {
    if (!pubkeyValue || expiration === undefined) return;
    const delay = expiration * 1000 - Date.now();
    if (delay <= 0) return;
    const timer = setTimeout(
      () => setExpiryTick((tick) => tick + 1),
      Math.min(delay + 50, 2_147_483_000),
    );
    return () => clearTimeout(timer);
  }, [pubkeyValue, expiration, expiryTick]);

  return { status, loading };
}

// ══════════════════════════════════════════════════════════════════
//  BATCHED EVENT-BY-ID FETCH
//
//  Resolving referenced notes (embeds, thread roots, quotes) used to
//  open ONE relay subscription per note. A community feed with many
//  note-link posts opened dozens of simultaneous REQs; relays such as
//  nos.lol cap concurrent subscriptions per connection, so most were
//  dropped and only the first couple resolved — the rest fell back to
//  a "note" pill / "Post not found". This is the batched fix: all id
//  lookups in a short window collapse into a SINGLE `{ ids: [...] }`
//  REQ per relay, so there is no subscription storm.
//
//  A user's personal NIP-65 read list may also not include the relay
//  where a referenced note lives, so we always query a broad fallback
//  set in addition to the viewer's read relays.
// ══════════════════════════════════════════════════════════════════

const EVENT_LOOKUP_RELAYS = [
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.net',
  'wss://relay.nostr.band',
  'wss://relay.snort.social',
  'wss://purplepag.es',
  'wss://nostr.wine',
];

const eventCache: Map<string, Event | null> = new Map();
const eventPending: Set<string> = new Set();
const eventCallbacks: Map<string, Set<(e: Event | null) => void>> = new Map();
let eventBatchTimer: any = null;
const eventBatchQueue: string[] = [];

function resolveEvent(id: string, event: Event | null) {
  // Keep the newest we've seen (edited posts can share an id space; ids are
  // unique per event so this simply records the first valid hit).
  if (event && eventCache.get(id)) return;
  eventCache.set(id, event);
  eventPending.delete(id);
  eventCallbacks.get(id)?.forEach(cb => cb(event));
  if (event) eventCallbacks.delete(id);
}

function flushEventBatch() {
  if (eventBatchQueue.length === 0) return;
  const ids = [...new Set(eventBatchQueue)];
  eventBatchQueue.length = 0;

  const subId = 'e' + (_nextId++);
  // Query the viewer's read relays PLUS the broad fallback set.
  const relays = [...new Set([...getReadRelays(), ...EVENT_LOOKUP_RELAYS])];

  subHandlers.set(subId, (data: any) => {
    if (data[0] === 'EVENT' && data[1] === subId) {
      const event = data[2] as Event;
      if (event?.id) resolveEvent(event.id, event);
    } else if (data[0] === 'EOSE' && data[1] === subId) {
      // Mark any ids we didn't get as null so we stop re-requesting, but
      // only after a short grace period to let slow relays deliver.
      setTimeout(() => {
        ids.forEach(id => {
          if (!eventCache.has(id)) resolveEvent(id, null);
        });
        closeSub(subId);
      }, 1500);
    }
  });

  // A single REQ with all ids — one subscription per relay, not per note.
  relays.forEach(url => sendReq(url, subId, [{ ids }]));

  // Hard safety timeout in case some relays never send EOSE.
  setTimeout(() => {
    ids.forEach(id => {
      if (!eventCache.has(id)) resolveEvent(id, null);
    });
    closeSub(subId);
  }, 8000);
}

function requestEvent(id: string, callback: (e: Event | null) => void) {
  const cached = eventCache.get(id);
  if (cached !== undefined) {
    callback(cached);
    if (cached !== null) return; // resolved hit — done
    // cached === null (previous miss): fall through to retry, since the
    // note may have propagated to relays since the last attempt.
  }

  if (!eventCallbacks.has(id)) eventCallbacks.set(id, new Set());
  eventCallbacks.get(id)!.add(callback);

  if (eventPending.has(id)) return;
  eventPending.add(id);
  eventBatchQueue.push(id);
  if (!eventBatchTimer) {
    // 30ms debounce collects the burst of embeds that mount together.
    eventBatchTimer = setTimeout(() => { eventBatchTimer = null; flushEventBatch(); }, 30);
  }
}

export function useNostrEvent(id: string | undefined, allRelays = false) {
  // `allRelays` retained for API compatibility. Resolution now always uses
  // the batched, broad-relay fetcher below, so referenced notes resolve
  // reliably regardless of how many embeds render at once.
  void allRelays;

  const [event, setEvent] = useState<Event | null>(() => (id ? eventCache.get(id) ?? null : null));
  const [loading, setLoading] = useState<boolean>(() => !!id && eventCache.get(id) === undefined);

  useEffect(() => {
    if (!id) { setEvent(null); setLoading(false); return; }
    // Also check locally-published events (not yet on relays).
    const local = getMatchingLocalEvents([{ ids: [id] }])[0];
    if (local) { setEvent(local); setLoading(false); return; }

    let cancelled = false;
    const cached = eventCache.get(id);
    if (cached !== undefined) setEvent(cached);
    setLoading(cached === undefined || cached === null);

    requestEvent(id, (e) => {
      if (cancelled) return;
      setEvent(e);
      setLoading(false);
    });

    return () => { cancelled = true; };
  }, [id]);

  return { event, loading };
}

