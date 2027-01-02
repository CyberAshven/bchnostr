// NIP-09 event deletion checks for notes authored by other clients.
//
// A kind-5 deletion event only hides events signed by the same author. The
// tracker batches the currently rendered event ids into `#e` queries, verifies
// each deletion signature and author, and notifies subscribed components.

import { useEffect, useMemo, useState } from 'react';
import { verifyEvent, type Event } from 'nostr-tools';
import { getReadRelays } from '../hooks/useNostrPublish';

const trustedDeletedIds = new Set<string>();
const confirmedDeletedIds = new Set<string>();
const pendingChecks = new Map<string, string>();
const checkedIds = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
const globalListeners = new Set<() => void>();

const BATCH_SIZE = 100;
const CHECK_TIMEOUT_MS = 5000;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function notifyId(id: string) {
  listeners.get(id)?.forEach((cb) => {
    try { cb(); } catch { /* ignore listener failure */ }
  });
  globalListeners.forEach((cb) => {
    try { cb(); } catch { /* ignore listener failure */ }
  });
}

/** Mark an event deleted locally after we publish its kind-5 deletion. */
export function markEventDeleted(eventId: string): void {
  if (!eventId) return;
  trustedDeletedIds.add(eventId);
  notifyId(eventId);
}

/**
 * Build NIP-09 deletion tags for an event. Regular events use e + k. Addressable
 * events also include the a coordinate so relays delete all versions up to the
 * request timestamp.
 */
export function buildDeletionEventTags(
  event: Pick<Event, 'id' | 'kind' | 'pubkey' | 'tags'>,
): string[][] {
  const tags: string[][] = [['e', event.id], ['k', String(event.kind)]];
  if (event.kind >= 30000 && event.kind < 40000) {
    const d = Array.isArray(event.tags)
      ? event.tags.find((tag) => Array.isArray(tag) && tag[0] === 'd' && typeof tag[1] === 'string')?.[1] ?? ''
      : '';
    tags.push(['a', `${event.kind}:${event.pubkey.toLowerCase()}:${d}`]);
  }
  return tags;
}

/** True when the event is locally deleted or confirmed deleted by its author. */
export function isEventDeleted(eventId: string | undefined | null): boolean {
  if (!eventId) return false;
  return trustedDeletedIds.has(eventId) || confirmedDeletedIds.has(eventId);
}

/**
 * Pure helper: given kind-5 events and a map of target event id to author
 * pubkey, return target ids validly deleted by their author.
 */
export function processDeletionEvents(
  events: Event[],
  pending: Map<string, string>,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    if (!ev || ev.kind !== 5 || !Array.isArray(ev.tags)) continue;
    if (typeof ev.pubkey !== 'string') continue;
    try {
      if (!verifyEvent(ev)) continue;
    } catch {
      continue;
    }
    const deleter = ev.pubkey.toLowerCase();
    for (const tag of ev.tags) {
      if (!Array.isArray(tag) || tag[0] !== 'e' || typeof tag[1] !== 'string') continue;
      const target = tag[1];
      const author = pending.get(target);
      if (!author || author.toLowerCase() !== deleter) continue;
      if (seen.has(target) || found.includes(target)) continue;
      seen.add(target);
      found.push(target);
    }
  }
  return found;
}

function flushDeletionChecks() {
  flushTimer = null;
  const batch: Array<[string, string]> = [];
  for (const entry of pendingChecks.entries()) {
    if (!checkedIds.has(entry[0])) batch.push(entry);
  }
  pendingChecks.clear();
  if (batch.length === 0) return;
  const relays = getReadRelays();
  if (relays.length === 0) return;

  for (let i = 0; i < batch.length; i += BATCH_SIZE) {
    const chunk = batch.slice(i, i + BATCH_SIZE);
    const authors = new Map(chunk);
    const ids = chunk.map(([id]) => id);
    for (const author of authors.keys()) checkedIds.add(author);

    for (const url of relays) {
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        continue;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { ws.close(); } catch { /* ignore close errors */ }
      };
      const timer = setTimeout(finish, CHECK_TIMEOUT_MS);
      ws.onopen = () => {
        try {
          ws.send(JSON.stringify([
            'REQ',
            'delchk_' + Math.random().toString(36).slice(2, 10),
            { kinds: [5], '#e': ids, limit: ids.length * 2 },
          ]));
        } catch {
          finish();
        }
      };
      ws.onmessage = (msg) => {
        try {
          const data = JSON.parse(String(msg.data));
          if (!Array.isArray(data)) return;
          if (data[0] === 'EVENT' && data[2]) {
            const found = processDeletionEvents([data[2] as Event], authors);
            for (const id of found) {
              if (confirmedDeletedIds.has(id)) continue;
              confirmedDeletedIds.add(id);
              notifyId(id);
            }
          } else if (data[0] === 'EOSE') {
            finish();
          }
        } catch { /* ignore malformed relay frames */ }
      };
      ws.onerror = () => finish();
      ws.onclose = () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
        }
      };
    }
  }
}

/** Queue a kind-5 lookup for one rendered event. */
export function requestEventDeletionCheck(eventId: string, authorPubkey: string): void {
  if (!eventId || !authorPubkey) return;
  if (isEventDeleted(eventId) || checkedIds.has(eventId) || pendingChecks.has(eventId)) return;
  pendingChecks.set(eventId, authorPubkey.toLowerCase());
  if (!flushTimer) flushTimer = setTimeout(flushDeletionChecks, 25);
}

/** Subscribe to deletion updates for one event id. */
export function subscribeEventDeletion(eventId: string, cb: () => void): () => void {
  let set = listeners.get(eventId);
  if (!set) {
    set = new Set();
    listeners.set(eventId, set);
  }
  set.add(cb);
  return () => {
    set?.delete(cb);
    if (set && set.size === 0) listeners.delete(eventId);
  };
}

/** Reactive deletion state for a single event. */
export function useEventDeleted(eventId?: string, authorPubkey?: string): boolean {
  const [state, setState] = useState(() => ({
    id: eventId,
    deleted: isEventDeleted(eventId),
  }));
  useEffect(() => {
    if (!eventId || !authorPubkey) return;
    const sync = () => setState({ id: eventId, deleted: isEventDeleted(eventId) });
    const unsubscribe = subscribeEventDeletion(eventId, sync);
    requestEventDeletionCheck(eventId, authorPubkey);
    return unsubscribe;
  }, [eventId, authorPubkey]);
  return state.id === eventId ? state.deleted : isEventDeleted(eventId);
}

/** Reactive set of deleted ids for a list of events (used before mapping feeds). */
export function useDeletedEventIds(events: Event[]): Set<string> {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const sync = () => setVersion((v) => v + 1);
    globalListeners.add(sync);
    for (const ev of events) {
      if (ev?.id && ev?.pubkey) {
        requestEventDeletionCheck(ev.id, ev.pubkey);
      }
    }
    return () => { globalListeners.delete(sync); };
  }, [events]);
  return useMemo(
    () => new Set(events.filter((ev) => isEventDeleted(ev?.id)).map((ev) => ev.id)),
    // setVersion re-renders on deletion updates; events drives recomputation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, confirmedDeletedIds.size, trustedDeletedIds.size],
  );
}
