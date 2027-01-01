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
  return !RELAY_BLOCKLIST.some((blocked) => url.includes(blocked));
}
