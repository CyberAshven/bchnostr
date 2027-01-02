// Relay URL policy shared by publishing, queries, NIP-17 and MLS.
// Local network addresses, the former operator relay and known-dead relays
// are never contacted.

export const RELAY_BLOCKLIST = [
  'umbrel.local',
  'localhost',
  '127.0.0.1',
  '192.168.',
  '10.0.',
  '10.1.',
  '172.16.',
  'relay.bchnostr.com', // former operator relay is never contacted
  'relay.nostr.bg', // frequently down
];

export function isRelayAllowed(url: string): boolean {
  const lower = url.toLowerCase();
  return !RELAY_BLOCKLIST.some((blocked) => lower.includes(blocked));
}

/** True for loopback, link-local and private-network relay hosts. */
export function isLocalRelayUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return false;
    if (host === 'localhost' || host === '::1' || host === 'lvh.me' || host.endsWith('.lvh.me')) return true;
    if (host.endsWith('.local')) return true;
    if (/^127(?:\.\d{1,3}){3}$/.test(host)) return true;
    if (/^10(?:\.\d{1,3}){3}$/.test(host)) return true;
    if (/^192\.168(?:\.\d{1,3}){2}$/.test(host)) return true;
    if (/^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * True when every configured relay is local/loopback. Hardcoded public
 * propagation relays must not be added to local-only configurations.
 */
export function isLocalOnlyRelayList(relays: string[]): boolean {
  return relays.length > 0 && relays.every((url) => isLocalRelayUrl(url));
}

/**
 * Normalize a relay WebSocket URL (RFC 3986-style scheme/host casing, default
 * port removal, dot-segment resolution and fragment stripping). Returns null
 * for non-ws(s) URLs, credentials, oversized values or blocklisted hosts.
 */
export function normalizeRelayUrl(
  raw: string,
  options: { wssOnly?: boolean } = {},
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const url = new URL(trimmed);
    if (options.wssOnly ? url.protocol !== 'wss:' : url.protocol !== 'wss:' && url.protocol !== 'ws:') {
      return null;
    }
    if (url.username || url.password) return null;
    if (!url.hostname) return null;
    url.hash = '';
    const normalized = url.toString();
    if (!isRelayAllowed(normalized)) return null;
    return normalized;
  } catch {
    return null;
  }
}

export function normalizeWssRelayUrl(raw: string): string | null {
  return normalizeRelayUrl(raw, { wssOnly: true });
}
