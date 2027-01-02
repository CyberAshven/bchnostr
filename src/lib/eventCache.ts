// ══════════════════════════════════════════════════════════════════
//  Persistent event cache (IndexedDB + in-memory mirror)
//
//  Problem this solves: BCH Nostr fetches each feed/thread live from a
//  subset of relays with time windows and limits. A post that genuinely
//  exists on Nostr (seen in notifications, or in Primal/Damus) could be
//  missing from the main feed or a thread simply because the relay it
//  lives on wasn't queried for that view, or it fell outside the
//  `since`/`limit` window.
//
//  Fix (the approach Primal uses): every event the app receives from ANY
//  query is recorded into a local database. Every new query is then
//  seeded with matching cached events, so once a post/comment has been
//  seen anywhere, it appears everywhere it belongs — reliably, offline,
//  and instantly on reload.
//
//  Design notes:
//   • An in-memory Map is the source of truth for READS (synchronous, so
//     it can seed queries during render with zero await).
//   • IndexedDB is the durable backing store, written asynchronously in
//     idle batches so it never blocks the UI.
//   • Bounded by count + age so it can't grow without limit.
// ══════════════════════════════════════════════════════════════════

import type { Event, Filter } from 'nostr-tools';

const DB_NAME = 'bchnostr-events';
const STORE = 'events';
const DB_VERSION = 1;

// Keep the cache bounded. These are generous — a week of browsing is a
// few thousand notes — but prevent unbounded growth.
const MAX_EVENTS = 20000;
const MAX_AGE_MS = 14 * 86400 * 1000; // 14 days

// Kinds worth persisting for feed/thread consistency. We deliberately do
// NOT cache ephemeral (20000–29999), DMs (4/14), or giant replaceable
// system events — only content people expect to re-see: notes, reposts,
// reactions, comments, long-form, zaps, polls.
const CACHEABLE_KINDS = new Set<number>([
  1,     // short text note
  6,     // repost (NIP-18)
  7,     // reaction
  11,    // NIP-7D forum thread
  16,    // generic repost
  818,   // NIP-54 wiki merge request
  1068,  // (app) poll/quote variant used in feeds
  1111,  // NIP-22 comment
  1617,  // NIP-34 patch
  1618,  // NIP-34 pull request
  1619,  // NIP-34 PR update
  1621,  // NIP-34 issue
  1630,  // NIP-34 status open
  1631,  // NIP-34 status applied
  1632,  // NIP-34 status closed
  1633,  // NIP-34 status draft
  9735,  // zap receipt
  10011, // NIP-51 interests / community list
  10992, // NIP-CD installed slash commands
  30617, // NIP-34 repository announcement
  30618, // NIP-34 repository state
  30818, // NIP-54 wiki article
  30819, // NIP-54 wiki redirect
  31992, // NIP-CD slash command definition
  30023, // long-form article
]);

// ── In-memory mirror (source of truth for reads) ─────────────────
const mem = new Map<string, Event>();
let loaded = false;

// ── IndexedDB plumbing ───────────────────────────────────────────
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDB(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('created_at', 'created_at');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

// ── Write batching ───────────────────────────────────────────────
let writeQueue: Event[] = [];
let writeScheduled = false;

function scheduleFlush() {
  if (writeScheduled) return;
  writeScheduled = true;
  const run = () => {
    writeScheduled = false;
    void flushWrites();
  };
  // Write during idle time so we never compete with rendering.
  if (typeof requestIdleCallback !== 'undefined') {
    requestIdleCallback(run, { timeout: 2000 });
  } else {
    setTimeout(run, 500);
  }
}

async function flushWrites() {
  if (writeQueue.length === 0) return;
  const batch = writeQueue;
  writeQueue = [];
  const db = await openDB();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    for (const ev of batch) store.put(ev);
  } catch {
    // Transaction failed (e.g. storage pressure) — the in-memory mirror
    // still holds the events for this session, so reads are unaffected.
  }
}

// ── Pruning ──────────────────────────────────────────────────────
let lastPrune = 0;
function maybePrune() {
  const now = Date.now();
  if (now - lastPrune < 60_000) return; // at most once a minute
  lastPrune = now;

  const cutoff = Math.floor((now - MAX_AGE_MS) / 1000);
  // Age-prune from memory.
  for (const [id, ev] of mem) {
    if (ev.created_at < cutoff) mem.delete(id);
  }
  // Count-prune: if still over the cap, drop the oldest.
  if (mem.size > MAX_EVENTS) {
    const sorted = [...mem.values()].sort((a, b) => a.created_at - b.created_at);
    const toDrop = mem.size - MAX_EVENTS;
    for (let i = 0; i < toDrop; i++) mem.delete(sorted[i].id);
  }

  // Mirror the prune to IndexedDB lazily.
  void (async () => {
    const db = await openDB();
    if (!db) return;
    try {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const idx = store.index('created_at');
      const range = IDBKeyRange.upperBound(cutoff);
      const cursorReq = idx.openCursor(range);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) { cursor.delete(); cursor.continue(); }
      };
    } catch { /* ignore */ }
  })();
}

// ── Public API ───────────────────────────────────────────────────

/** Hydrate the in-memory mirror from IndexedDB. Call once at startup. */
export async function loadEventCache(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const db = await openDB();
  if (!db) return;
  try {
    const cutoff = Math.floor((Date.now() - MAX_AGE_MS) / 1000);
    const tx = db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const req = store.getAll();
    await new Promise<void>((resolve) => {
      req.onsuccess = () => {
        const all = (req.result as Event[]) || [];
        for (const ev of all) {
          if (ev && ev.id && ev.created_at >= cutoff) mem.set(ev.id, ev);
        }
        resolve();
      };
      req.onerror = () => resolve();
    });
  } catch {
    // ignore — app works fine with an empty cache
  }
}

/** Record received events into the cache (memory now, IndexedDB soon). */
export function recordEvents(events: Event[]): void {
  if (!events || events.length === 0) return;
  let added = false;
  for (const ev of events) {
    if (!ev || !ev.id || typeof ev.kind !== 'number') continue;
    if (!CACHEABLE_KINDS.has(ev.kind)) continue;
    const existing = mem.get(ev.id);
    if (existing) continue; // immutable by id — already have it
    mem.set(ev.id, ev);
    writeQueue.push(ev);
    added = true;
  }
  if (added) {
    scheduleFlush();
    maybePrune();
  }
}

/** Does this event match a single Nostr filter? (mirrors useNostrQuery) */
function matchesFilter(event: Event, filter: Filter): boolean {
  if (filter.ids && !filter.ids.includes(event.id)) return false;
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  if (filter.since && event.created_at < filter.since) return false;
  if (filter.until && event.created_at > filter.until) return false;
  for (const key of Object.keys(filter)) {
    if (key.startsWith('#') && key.length === 2) {
      const tagName = key[1];
      const values = (filter as Record<string, unknown>)[key] as string[] | undefined;
      if (values && values.length > 0) {
        const eventTagValues = event.tags
          .filter((t: string[]) => t[0] === tagName)
          .map((t: string[]) => t[1]);
        if (!values.some(v => eventTagValues.includes(v))) return false;
      }
    }
  }
  return true;
}

/**
 * Return cached events matching ANY of the given filters. Synchronous —
 * reads the in-memory mirror so it can seed a query during render.
 * Respects each filter's `limit` loosely (caps total to avoid huge lists).
 */
export function getCachedMatching(filters: Filter[]): Event[] {
  if (mem.size === 0 || !filters || filters.length === 0) return [];
  const out: Event[] = [];
  // A reasonable ceiling so seeding a broad query doesn't dump thousands
  // of events into a feed at once; the live query refines from here.
  const maxLimit = Math.max(...filters.map(f => f.limit ?? 200), 200);
  for (const ev of mem.values()) {
    if (filters.some(f => matchesFilter(ev, f))) {
      out.push(ev);
      if (out.length >= maxLimit * 2) break;
    }
  }
  out.sort((a, b) => b.created_at - a.created_at);
  return out;
}

/** Diagnostics: current in-memory cache size. */
export function eventCacheSize(): number {
  return mem.size;
}
