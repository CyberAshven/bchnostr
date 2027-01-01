import { describe, it, expect, afterEach } from 'vitest';
import { allowedDmRelays, dmLookupRelays, getActiveNip44Signer } from './nip17Relay';

function setSigner(signer: unknown) {
  Object.defineProperty(window, 'nostr', {
    configurable: true,
    writable: true,
    value: signer,
  });
}

afterEach(() => {
  setSigner(undefined);
});

describe('NIP-17 relay helpers', () => {
  it('keeps only allowed TLS relays and deduplicates', () => {
    expect(allowedDmRelays([
      'wss://relay.paytaca.com',
      'wss://relay.bchnostr.com',
      'wss://localhost:8080',
      'wss://127.0.0.1:8443',
      'ws://insecure.example',
      'https://not-a-relay.example',
      'wss://nos.lol',
      'wss://relay.paytaca.com',
    ])).toEqual(['wss://relay.paytaca.com', 'wss://nos.lol']);
  });

  it('includes the Paytaca discovery relay in DM lookup/publish relays', () => {
    const relays = dmLookupRelays();
    expect(relays).toContain('wss://relay.paytaca.com');
    for (const url of relays) {
      expect(url.startsWith('wss://')).toBe(true);
    }
  });

  it('returns a NIP-44 signer only when every method is present', () => {
    setSigner(undefined);
    expect(getActiveNip44Signer()).toBeNull();

    setSigner({ getPublicKey: async () => 'a'.repeat(64) });
    expect(getActiveNip44Signer()).toBeNull();

    const complete = {
      getPublicKey: async () => 'a'.repeat(64),
      signEvent: async <T,>(event: T) => event,
      nip44: {
        encrypt: async () => 'ciphertext',
        decrypt: async () => 'plaintext',
      },
    };
    setSigner(complete);
    expect(getActiveNip44Signer()).toBe(complete);
  });
});
