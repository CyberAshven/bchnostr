import { describe, expect, it } from 'vitest';
import { isLocalOnlyRelayList, isLocalRelayUrl, isRelayAllowed } from './relayPolicy';

describe('relayPolicy local relay detection', () => {
  it('recognizes loopback, lvh.me and private-network hosts', () => {
    for (const url of [
      'wss://localhost:8080',
      'wss://127.0.0.1:8443',
      'wss://[::1]:8443',
      'wss://lvh.me:4443',
      'wss://app.lvh.me:4443',
      'wss://relay.local',
      'wss://192.168.1.20:9000',
      'wss://10.0.0.5:9000',
      'wss://172.16.4.2:9000',
      'wss://172.31.255.1:9000',
    ]) {
      expect(isLocalRelayUrl(url), url).toBe(true);
    }
  });

  it('does not classify public or invalid URLs as local', () => {
    for (const url of [
      'wss://relay.primal.net',
      'wss://nos.lol',
      'wss://172.32.0.1:9000',
      'wss://192.169.1.1:9000',
      'not-a-url',
    ]) {
      expect(isLocalRelayUrl(url), url).toBe(false);
    }
  });

  it('treats a list as local-only only when every relay is local', () => {
    expect(isLocalOnlyRelayList(['wss://lvh.me:4443'])).toBe(true);
    expect(isLocalOnlyRelayList(['wss://lvh.me:4443', 'wss://192.168.1.5:9000'])).toBe(true);
    expect(isLocalOnlyRelayList(['wss://lvh.me:4443', 'wss://nos.lol'])).toBe(false);
    expect(isLocalOnlyRelayList([])).toBe(false);
  });

  it('keeps the existing blocklist behavior', () => {
    expect(isRelayAllowed('wss://relay.bchnostr.com')).toBe(false);
    expect(isRelayAllowed('wss://relay.primal.net')).toBe(true);
    expect(isRelayAllowed('wss://lvh.me:4443')).toBe(true);
  });
});
