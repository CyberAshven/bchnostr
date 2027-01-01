// ══════════════════════════════════════════════════════════════════
//  Coordinated-spam detector (Phase B)
//
//  Catches the spam that pattern filters miss: the SAME promotional
//  message, link, or mention blasted from MANY throwaway accounts at
//  once. No single post looks spammy in isolation — the signal is the
//  coordination across authors.
//
//  Adapted (client-side, in-memory, network-free) from two Ditto
//  server-side policies — @nostrify/policies + ditto-relay, MIT:
//    • AntiDuplicationPolicy — identical content reposted within a window.
//    • The relay's flood detector (FLOOD_MIN_AUTHORS): reject a note whose
//      mentions/links overlap (Jaccard ≥ 0.5) with ones several other
//      pubkeys posted in the last ~10 minutes.
//
//  We can't reject (we're a browser reading many relays), so this feeds a
//  SIGNAL into the spamScore pipeline; the decision stays reversible, and
//  the user's own posts / follows / the operator are never flagged (the
//  scorer enforces that, not this module).
//
//  Cost: O(1) per recorded event, bounded memory, no network, no CPU
//  spikes — safe for mobile.
// ══════════════════════════════════════════════════════════════════

import type { Event } from 'nostr-tools';

// How many DISTINCT authors must share a fingerprint in the window before
// it's treated as a coordinated campaign. Mirrors Ditto's FLOOD_MIN_AUTHORS
// default of 3.
export const FLOOD_MIN_AUTHORS = 3;

// Rolling window. Ditto uses ~10 minutes; a campaign fires in a burst.
const WINDOW_MS = 10 * 60 * 1000;

// Don't fingerprint trivially-short content (mirrors AntiDuplicationPolicy
// minLength) — many people legitimately say "gm" / "🔥". Below this, only
// the LINK fingerprint counts, never the text fingerprint.
const MIN_CONTENT_LEN = 20;

// Hard caps so the maps can never grow without bound on a long session.
const MAX_FINGERPRINTS = 5000;

interface Bucket {
  authors: Set<string>;
  last: number; // most recent timestamp (ms) a matching event was seen
}

// fingerprint -> bucket. Separate maps for content vs. link/mention so a
// shared link is caught even when wrapper text differs.
const contentMap = new Map<string, Bucket>();
const linkMap = new Map<string, Bucket>();

let lastPrune = 0;

function prune(now: number) {
  if (now - lastPrune < 30_000 && contentMap.size < MAX_FINGERPRINTS && linkMap.size < MAX_FINGERPRINTS) {
    return;
  }
  lastPrune = now;
  const cutoff = now - WINDOW_MS;
  for (const map of [contentMap, linkMap]) {
    for (const [fp, bucket] of map) {
      if (bucket.last < cutoff) map.delete(fp);
    }
    // If still oversized, drop oldest buckets.
    if (map.size > MAX_FINGERPRINTS) {
      const sorted = [...map.entries()].sort((a, b) => a[1].last - b[1].last);
      const drop = map.size - MAX_FINGERPRINTS;
      for (let i = 0; i < drop; i++) map.delete(sorted[i][0]);
    }
  }
}

// ── Fingerprint extraction ───────────────────────────────────────

/** Normalize content to a stable fingerprint: lowercase, collapse
 *  whitespace, strip URLs/mentions/punctuation so wrapper variations of
 *  the same promo ("🚀 claim now!" vs "claim now 🚀") still collide. */
function contentFingerprint(content: string): string | null {
  const stripped = content
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')          // remove URLs (handled separately)
    .replace(/nostr:[a-z0-9]+/g, ' ')         // remove nostr mentions
    .replace(/[^a-z0-9\s]/g, ' ')             // drop emoji/punctuation
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped.length < MIN_CONTENT_LEN) return null;
  return stripped.slice(0, 160);
}

/** Registrable-ish host + a few path chars, so the same tracking link
 *  (ignoring the rotating ?ref= code) collides across authors. */
function linkFingerprints(content: string): string[] {
  const out = new Set<string>();
  const urls = content.match(/https?:\/\/[^\s]+/gi) || [];
  for (const raw of urls) {
    try {
      const u = new URL(raw);
      // host + pathname, without the query — the ?ref= code rotates per post.
      const fp = (u.host + u.pathname).toLowerCase().replace(/\/+$/, '');
      if (fp) out.add('u:' + fp);
    } catch {
      // Malformed URL — fall back to a coarse host grab.
      const m = raw.toLowerCase().match(/https?:\/\/([^/\s]+)/);
      if (m) out.add('u:' + m[1]);
    }
  }
  return [...out];
}

function touch(map: Map<string, Bucket>, fp: string, pubkey: string, now: number) {
  let b = map.get(fp);
  if (!b) { b = { authors: new Set(), last: 0 }; map.set(fp, b); }
  b.authors.add(pubkey);
  if (now > b.last) b.last = now;
}

// ── Public API ───────────────────────────────────────────────────

/** Record events received from relays so coordination can be detected.
 *  Only kind-1 / 1068 top-level-ish notes are tracked. */
export function recordForCoordination(events: Event[]): void {
  if (!events || events.length === 0) return;
  const now = Date.now();
  for (const ev of events) {
    if (!ev || (ev.kind !== 1 && ev.kind !== 1068) || !ev.pubkey) continue;
    const cfp = contentFingerprint(ev.content || '');
    if (cfp) touch(contentMap, cfp, ev.pubkey, now);
    for (const lfp of linkFingerprints(ev.content || '')) {
      touch(linkMap, lfp, ev.pubkey, now);
    }
  }
  prune(now);
}

/**
 * Is this event part of a coordinated campaign? True when its content OR a
 * link it carries has been posted by at least FLOOD_MIN_AUTHORS DISTINCT
 * authors inside the window. The event's own author counts, so a genuine
 * solo poster (1 author) is never flagged.
 */
export function isCoordinatedSpam(event: Event): boolean {
  if (!event || (event.kind !== 1 && event.kind !== 1068)) return false;
  const now = Date.now();
  const cutoff = now - WINDOW_MS;

  const cfp = contentFingerprint(event.content || '');
  if (cfp) {
    const b = contentMap.get(cfp);
    if (b && b.last >= cutoff && b.authors.size >= FLOOD_MIN_AUTHORS) return true;
  }
  for (const lfp of linkFingerprints(event.content || '')) {
    const b = linkMap.get(lfp);
    if (b && b.last >= cutoff && b.authors.size >= FLOOD_MIN_AUTHORS) return true;
  }
  return false;
}

/** Diagnostics for tuning. */
export function coordinationStats(): { contentKeys: number; linkKeys: number } {
  return { contentKeys: contentMap.size, linkKeys: linkMap.size };
}
