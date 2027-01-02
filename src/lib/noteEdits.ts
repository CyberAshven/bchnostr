// Note edit resolution for public kind 1 notes.
//
// There is no merged NIP for editing kind 1 notes. This client supports the
// open NIP-41 proposal (nostr-protocol/nips PR #1090): kind 1010 events
// authored by the original author with an e tag pointing at the original note.
// The original event id, created_at and replies/likes/tips stay intact; clients
// that understand kind 1010 render the newest edit content on the original.
// Legacy `-edit-of` kind 1 replacements from earlier BCHNostr builds remain
// readable where the old feed reducers handled them.
//
// Edit events are fetched in batches by e tag, verified (author and signature)
// and cached in memory, similar to NIP-09 deletion checks in eventDeletions.ts.

import { useEffect, useState } from 'react';
import { verifyEvent, type Event } from 'nostr-tools';
import { getLocalEvents, getReadRelays } from '../hooks/useNostrPublish';

export const NOTE_EDIT_KIND = 1010;
export const LEGACY_NOTE_EDIT_TAG = '-edit-of';

const HEX64 = /^[0-9a-f]{64}$/i;
const BATCH_SIZE = 100;
const CHECK_TIMEOUT_MS = 5000;

export interface PendingEditCheck {
  authorPubkey: string;
  kind?: number;
}

export interface NoteEditInfo {
  eventId: string;
  targetId: string;
  authorPubkey: string;
  content: string;
  createdAt: number;
  source: 'nip41' | 'legacy';
}

export interface NoteEditTemplate {
  kind: typeof NOTE_EDIT_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

const latestEdits = new Map<string, Event>();
const latestInfos = new Map<string, NoteEditInfo>();
const editHistory = new Map<string, Map<string, Event>>();
const pendingChecks = new Map<string, PendingEditCheck>();
const checkedIds = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function notifyTarget(targetId: string): void {
  listeners.get(targetId)?.forEach((cb) => {
    try { cb(); } catch { /* ignore listener failure */ }
  });
}

/** Return the original event id an edit event refers to, or null. */
export function getEditTargetId(event: Pick<Event, 'kind' | 'tags'>): string | null {
  if (!Array.isArray(event.tags)) return null;
  if (event.kind === NOTE_EDIT_KIND) {
    const eTag = event.tags.find(
      (tag) => Array.isArray(tag) && tag[0] === 'e' && typeof tag[1] === 'string',
    );
    const id = eTag?.[1]?.toLowerCase();
    return id && HEX64.test(id) ? id : null;
  }
  if (event.kind === 1) {
    const legacy = event.tags.find(
      (tag) => Array.isArray(tag) && tag[0] === LEGACY_NOTE_EDIT_TAG && typeof tag[1] === 'string',
    );
    const id = legacy?.[1]?.toLowerCase();
    return id && HEX64.test(id) ? id : null;
  }
  return null;
}

/** Convert an edit event into its metadata, or null when malformed. */
export function noteEditInfoFromEvent(event: Event): NoteEditInfo | null {
  if (!event || typeof event.pubkey !== 'string' || typeof event.content !== 'string') return null;
  const targetId = getEditTargetId(event);
  if (!targetId) return null;
  const source = event.kind === NOTE_EDIT_KIND ? 'nip41' : 'legacy';
  return {
    eventId: event.id,
    targetId,
    authorPubkey: event.pubkey.toLowerCase(),
    content: event.content,
    createdAt: event.created_at,
    source,
  };
}

function isNewerEdit(candidate: Event, existing: Event): boolean {
  if (candidate.created_at !== existing.created_at) return candidate.created_at > existing.created_at;
  return candidate.id > existing.id;
}

/** Build a NIP-41 draft kind 1010 edit for a kind 1 note. */
export function buildNoteEditTemplate(
  original: Pick<Event, 'id' | 'kind'>,
  content: string,
  createdAt = Math.floor(Date.now() / 1000),
): NoteEditTemplate {
  if (original.kind !== 1) throw new Error('Kind 1010 edits only apply to kind 1 notes');
  if (!HEX64.test(original.id)) throw new Error('Original note id is invalid');
  const trimmed = typeof content === 'string' ? content.trim() : '';
  if (!trimmed) throw new Error('Edited content cannot be empty');
  return {
    kind: NOTE_EDIT_KIND,
    content: trimmed,
    tags: [['e', original.id]],
    created_at: createdAt,
  };
}

/**
 * Pure helper: verify kind 1010 edit events and return the newest valid edit
 * per pending target id, requiring the edit author to match the target author.
 */
export function processEditEvents(
  events: Event[],
  pending: Map<string, PendingEditCheck>,
): Map<string, Event> {
  const best = new Map<string, Event>();
  for (const { targetId, event } of collectValidPendingEdits(events, pending)) {
    const existing = best.get(targetId);
    if (!existing || isNewerEdit(event, existing)) best.set(targetId, event);
  }
  return best;
}

function storeEdit(targetId: string, event: Event): void {
  const info = noteEditInfoFromEvent(event);
  if (!info || info.targetId !== targetId) return;
  let history = editHistory.get(targetId);
  if (!history) {
    history = new Map();
    editHistory.set(targetId, history);
  }
  history.set(event.id, event);
  const existingEvent = latestEdits.get(targetId);
  if (existingEvent && !isNewerEdit(event, existingEvent)) return;
  latestEdits.set(targetId, event);
  latestInfos.set(targetId, info);
  notifyTarget(targetId);
}

/** Mark a locally published edit immediately so the UI updates before relay fetch. */
export function markNoteEdit(targetId: string, event: Event): void {
  const id = targetId.toLowerCase();
  const info = noteEditInfoFromEvent(event);
  if (!info || info.targetId !== id || info.source !== 'nip41') return;
  try {
    if (!verifyEvent(event)) return;
  } catch {
    return;
  }
  storeEdit(id, event);
}

/** Latest known edit info for an event id, or null. */
export function getNoteEditInfo(targetId: string | undefined | null): NoteEditInfo | null {
  if (!targetId) return null;
  return latestInfos.get(targetId.toLowerCase()) ?? null;
}

function collectValidPendingEdits(
  events: Event[],
  pending: Map<string, PendingEditCheck>,
): Array<{ targetId: string; event: Event }> {
  const valid: Array<{ targetId: string; event: Event }> = [];
  for (const ev of events) {
    if (!ev || ev.kind !== NOTE_EDIT_KIND || !Array.isArray(ev.tags) || typeof ev.pubkey !== 'string') continue;
    if (typeof ev.id !== 'string' || typeof ev.sig !== 'string' || typeof ev.content !== 'string') continue;
    const targetId = getEditTargetId(ev);
    if (!targetId) continue;
    const check = pending.get(targetId);
    if (!check) continue;
    if (ev.pubkey.toLowerCase() !== check.authorPubkey.toLowerCase()) continue;
    if (check.kind !== undefined && check.kind !== 1) continue;
    try {
      if (!verifyEvent(ev)) continue;
    } catch {
      continue;
    }
    valid.push({ targetId, event: ev });
  }
  return valid;
}

/** All verified known kind 1010 edits for a note, sorted oldest to newest. */
export function getNoteEditHistory(targetId: string | undefined | null): NoteEditInfo[] {
  if (!targetId) return [];
  const id = targetId.toLowerCase();
  const history = editHistory.get(id);
  if (!history || history.size === 0) return [];
  return [...history.values()]
    .map(noteEditInfoFromEvent)
    .filter((info): info is NoteEditInfo => !!info)
    .sort((a, b) => a.createdAt - b.createdAt || (a.eventId < b.eventId ? -1 : 1));
}

/** All known kind 1010 edit event ids for a note (cache + local store). */
export function getNoteEditEventIds(targetId: string | undefined | null): string[] {
  if (!targetId) return [];
  const id = targetId.toLowerCase();
  const ids = new Set<string>();
  const history = editHistory.get(id);
  if (history) for (const eventId of history.keys()) ids.add(eventId);
  const latest = latestEdits.get(id);
  if (latest) ids.add(latest.id);
  for (const ev of getLocalEvents()) {
    if (!ev || ev.kind !== NOTE_EDIT_KIND) continue;
    if (getEditTargetId(ev) === id && typeof ev.id === 'string') ids.add(ev.id);
  }
  return [...ids];
}

/**
 * Add kind 1010 edit event ids to a NIP-09 deletion request so a deleted note
 * also removes its edit chain on cooperating relays.
 */
export function appendEditDeletionTags(tags: string[][], targetId: string): void {
  const editIds = getNoteEditEventIds(targetId);
  if (editIds.length === 0) return;
  for (const id of editIds) {
    if (!tags.some((tag) => tag[0] === 'e' && tag[1] === id)) tags.push(['e', id]);
  }
  if (!tags.some((tag) => tag[0] === 'k' && tag[1] === String(NOTE_EDIT_KIND))) {
    tags.push(['k', String(NOTE_EDIT_KIND)]);
  }
}

function findLocalEdit(targetId: string, authorPubkey: string): Event | null {
  const author = authorPubkey.toLowerCase();
  let best: Event | null = null;
  for (const ev of getLocalEvents()) {
    if (!ev || ev.kind !== NOTE_EDIT_KIND) continue;
    if (typeof ev.pubkey !== 'string' || ev.pubkey.toLowerCase() !== author) continue;
    if (getEditTargetId(ev) !== targetId) continue;
    try {
      if (!verifyEvent(ev)) continue;
    } catch {
      continue;
    }
    if (!best || isNewerEdit(ev, best)) best = ev;
  }
  return best;
}

function flushEditChecks(): void {
  flushTimer = null;
  const batch: Array<[string, PendingEditCheck]> = [];
  for (const entry of pendingChecks.entries()) {
    if (!checkedIds.has(entry[0])) batch.push(entry);
  }
  pendingChecks.clear();
  if (batch.length === 0) return;
  const relays = getReadRelays();
  if (relays.length === 0) return;

  for (let i = 0; i < batch.length; i += BATCH_SIZE) {
    const chunk = batch.slice(i, i + BATCH_SIZE);
    const pending = new Map(chunk);
    const ids = chunk.map(([id]) => id);
    for (const id of ids) checkedIds.add(id);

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
            'editchk_' + Math.random().toString(36).slice(2, 10),
            { kinds: [NOTE_EDIT_KIND], '#e': ids, limit: ids.length * 4 },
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
            for (const found of collectValidPendingEdits([data[2] as Event], pending)) {
              storeEdit(found.targetId, found.event);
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

/** Queue a kind 1010 edit lookup for one visible kind 1 event. */
export function requestNoteEditCheck(
  eventId: string,
  authorPubkey: string,
  kind?: number,
): void {
  if (!eventId || !authorPubkey) return;
  if (kind !== undefined && kind !== 1) return;
  const id = eventId.toLowerCase();
  if (latestEdits.has(id) || checkedIds.has(id) || pendingChecks.has(id)) return;
  const local = findLocalEdit(id, authorPubkey);
  if (local) {
    storeEdit(id, local);
    return;
  }
  pendingChecks.set(id, { authorPubkey: authorPubkey.toLowerCase(), kind });
  if (!flushTimer) flushTimer = setTimeout(flushEditChecks, 25);
}

/** Subscribe to edit updates for one target event id. */
export function subscribeNoteEdit(targetId: string, cb: () => void): () => void {
  let set = listeners.get(targetId);
  if (!set) {
    set = new Set();
    listeners.set(targetId, set);
  }
  set.add(cb);
  return () => {
    set?.delete(cb);
    if (set && set.size === 0) listeners.delete(targetId);
  };
}

/** Reactive latest kind 1010 edit for a kind 1 note. */
export function useNoteEdit(
  eventId: string | undefined,
  authorPubkey: string | undefined,
  kind?: number,
): NoteEditInfo | null {
  const [state, setState] = useState(() => ({
    id: eventId,
    edit: getNoteEditInfo(eventId),
  }));
  useEffect(() => {
    if (!eventId || !authorPubkey) return;
    const sync = () => setState({ id: eventId, edit: getNoteEditInfo(eventId) });
    const unsubscribe = subscribeNoteEdit(eventId, sync);
    requestNoteEditCheck(eventId, authorPubkey, kind);
    return unsubscribe;
  }, [eventId, authorPubkey, kind]);
  return state.id === eventId ? state.edit : getNoteEditInfo(eventId);
}
