import { describe, it, expect, beforeEach } from 'vitest';
import { getReadRelays, isRelayAllowed } from '../hooks/useNostrPublish';

describe('relay block list', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('blocks the former operator relay and allows a public relay', () => {
    expect(isRelayAllowed('wss://relay.bchnostr.com')).toBe(false);
    expect(isRelayAllowed('wss://relay.bchnostr.com/')).toBe(false);
    expect(isRelayAllowed('wss://nos.lol')).toBe(true);
  });

  it('drops blocked relays from saved relay settings', () => {
    localStorage.setItem('nostr:app-config', JSON.stringify({
      relayMetadata: {
        relays: [
          { url: 'wss://relay.bchnostr.com', read: true, write: true },
          { url: 'wss://nos.lol', read: true, write: true },
        ],
      },
    }));
    expect(getReadRelays()).toEqual(['wss://nos.lol']);
    expect(getReadRelays()).not.toContain('wss://relay.bchnostr.com');
  });
});
