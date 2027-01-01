// ── Subscribed Topics ────────────────────────────────────────────
//
// Lets users follow Nostr hashtags (NIP-01 `t` tags) and read a feed of
// matching posts from across the whole Nostr network — not just BCH Nostr
// users. Subscriptions are a purely client-side preference, persisted in
// localStorage under the app's `bchnostr:*` namespace, mirroring the
// existing mute-list / first-seen storage pattern.
//
// Topics are stored normalized: lowercased, trimmed, without a leading
// `#`, matching how the Composer already emits `t` tags. This keeps our
// relay filters (`#t`) interoperable with every other Nostr client.

const TOPICS_KEY = 'bchnostr:subscribed-topics';
const MUTED_TOPICS_KEY = 'bchnostr:muted-topics';

// Popular BCH-focused starting points surfaced in the manage UI. Users can
// subscribe to ANY valid topic — these are just convenient suggestions.
export const SUGGESTED_TOPICS: string[] = [
  'bitcoincash',
  'bch',
  'cashtokens',
  'bchnostr',
  'nostr',
  'cashfusion',
  'electroncash',
  'flipstarter',
  'bitcoin',
  'cashscript',
];

/**
 * Normalize a hashtag for storage and filtering:
 *  - strip a leading '#'
 *  - trim surrounding whitespace
 *  - lowercase (hashtags are matched case-insensitively)
 *  - keep only the leading run of valid tag characters (letters, digits,
 *    underscore) so "bch!" → "bch" and "#Bitcoin Cash" → "bitcoin"
 *
 * Returns '' for input that contains no valid topic characters.
 */
export function normalizeTopic(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
  if (s.startsWith('#')) s = s.slice(1);
  s = s.trim().toLowerCase();
  const match = s.match(/[a-z0-9_]+/);
  return match ? match[0] : '';
}

/** Is this a usable topic string? (non-empty, at least 2 chars) */
export function isValidTopic(raw: string): boolean {
  const t = normalizeTopic(raw);
  return t.length >= 2;
}

// ── Persistence ──────────────────────────────────────────────────

function readList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    // De-dupe + normalize defensively in case of older/dirty data.
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      const t = normalizeTopic(String(item));
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    }
    return out;
  } catch {
    return [];
  }
}

function writeList(key: string, list: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Storage full / unavailable — fail silently, in-memory state still works.
  }
}

// ── Module-level store + subscription ────────────────────────────
// A tiny observable so the feed tab and the manage dialog stay in sync
// without prop-drilling or a context provider.

let _topics: string[] = readList(TOPICS_KEY);
let _mutedTopics: string[] = readList(MUTED_TOPICS_KEY);
const _listeners = new Set<() => void>();

function _emit() {
  for (const fn of _listeners) fn();
}

export function subscribeToStore(listener: () => void): () => void {
  _listeners.add(listener);
  return () => { _listeners.delete(listener); };
}

export function getSubscribedTopics(): string[] {
  return _topics;
}

export function getMutedTopics(): string[] {
  return _mutedTopics;
}

export function isSubscribed(topic: string): boolean {
  const t = normalizeTopic(topic);
  return !!t && _topics.includes(t);
}

export function isTopicMuted(topic: string): boolean {
  const t = normalizeTopic(topic);
  return !!t && _mutedTopics.includes(t);
}

export function subscribeTopic(topic: string) {
  const t = normalizeTopic(topic);
  if (!t || t.length < 2 || _topics.includes(t)) return;
  _topics = [..._topics, t];
  writeList(TOPICS_KEY, _topics);
  // Subscribing to a topic implicitly un-mutes it.
  if (_mutedTopics.includes(t)) {
    _mutedTopics = _mutedTopics.filter(x => x !== t);
    writeList(MUTED_TOPICS_KEY, _mutedTopics);
  }
  _emit();
}

export function unsubscribeTopic(topic: string) {
  const t = normalizeTopic(topic);
  if (!t || !_topics.includes(t)) return;
  _topics = _topics.filter(x => x !== t);
  writeList(TOPICS_KEY, _topics);
  _emit();
}

export function toggleTopic(topic: string) {
  if (isSubscribed(topic)) unsubscribeTopic(topic);
  else subscribeTopic(topic);
}

/** Mute a topic: hide posts whose ONLY matching topic is this one. */
export function muteTopic(topic: string) {
  const t = normalizeTopic(topic);
  if (!t || _mutedTopics.includes(t)) return;
  _mutedTopics = [..._mutedTopics, t];
  writeList(MUTED_TOPICS_KEY, _mutedTopics);
  _emit();
}

export function unmuteTopic(topic: string) {
  const t = normalizeTopic(topic);
  if (!t || !_mutedTopics.includes(t)) return;
  _mutedTopics = _mutedTopics.filter(x => x !== t);
  writeList(MUTED_TOPICS_KEY, _mutedTopics);
  _emit();
}

/**
 * Extract the set of normalized topic tags from an event's `t` tags.
 * Used to match events against subscriptions and to dedupe/label.
 */
export function eventTopics(event: { tags?: string[][] }): Set<string> {
  const out = new Set<string>();
  const tags = event.tags || [];
  for (const tag of tags) {
    if (tag[0] === 't' && typeof tag[1] === 'string') {
      const t = normalizeTopic(tag[1]);
      if (t) out.add(t);
    }
  }
  return out;
}
