// NIP-31: dealing with unknown event kinds via the `alt` tag.
// Draft and unrecommended, kept as a small safe fallback for custom events.

const KNOWN_EVENT_KINDS = new Set<number>([
  0, 1, 3, 4, 5, 6, 7, 8, 9, 11, 13, 16, 20, 21, 22, 24, 54, 62, 64,
  442, 443, 444, 445, 818, 1018, 1059, 1063, 1068, 1111, 1222, 1234,
  1244, 1311, 1337, 1984, 1985, 2003, 2004, 7516, 7517, 8000, 8001,
  9734, 9735, 9802, 10000, 10002, 10003, 10009, 10010, 10011, 10013,
  10040, 10050, 10051, 10054, 10064, 10133, 10166, 10312, 10317,
  10992, 13534, 15128, 1617, 1618, 1619, 1621, 1630, 1631, 1632, 1633,
  28934, 28935, 28936, 30005, 30009, 30023, 30024, 30078, 30100, 30117,
  30118, 30119, 30166, 30311, 30312, 30315, 30382, 30383, 30384, 30385,
  30402, 30443, 30499, 30617, 30618, 30818, 30819, 31234, 31922, 31923,
  31925, 31990, 31992, 33534, 34235, 34236, 34550, 35128, 37516, 37517,
  38383, 39000, 39001, 39002, 39003, 39004, 39005, 39701,
]);

/** Return the first non-empty `alt` tag, bounded for display. */
export function getEventAlt(
  tags: readonly (readonly string[])[] | null | undefined,
  maxLength = 500,
): string | null {
  if (!Array.isArray(tags)) return null;
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag[0] !== 'alt' || typeof tag[1] !== 'string') continue;
    let clean = '';
    for (const ch of tag[1]) {
      const code = ch.charCodeAt(0);
      clean += code < 0x20 || code === 0x7f ? ' ' : ch;
    }
    clean = clean.trim();
    if (clean) return clean.slice(0, maxLength);
  }
  return null;
}

/** True for kinds BCHNostr has no dedicated renderer or protocol handling for. */
export function isUnknownEventKind(kind: number): boolean {
  return Number.isInteger(kind) && !KNOWN_EVENT_KINDS.has(kind);
}

/**
 * Fallback display text for an unknown event kind: the NIP-31 `alt` summary
 * when present, otherwise null so callers can show a generic event card.
 */
export function unknownEventAlt(
  event: { kind?: number; tags?: readonly (readonly string[])[] } | null | undefined,
): string | null {
  if (!event || typeof event.kind !== 'number') return null;
  if (!isUnknownEventKind(event.kind)) return null;
  return getEventAlt(event.tags);
}
