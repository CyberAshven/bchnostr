import { describe, it, expect, afterEach, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, SimplePool } from 'nostr-tools';
import {
  allowedDmRelays,
  clearDmRelayCache,
  clearNip17EncryptionKeyCache,
  dmLookupRelays,
  fetchNip17EncryptionKey,
  getActiveNip44Signer,
} from './nip17Relay';

function setSigner(signer: unknown) {
  Object.defineProperty(window, 'nostr', {
    configurable: true,
    writable: true,
    value: signer,
  });
}

afterEach(() => {
  setSigner(undefined);
  vi.restoreAllMocks();
  clearNip17EncryptionKeyCache();
  clearDmRelayCache();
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

  it('fetches and caches kind 10044 encryption keys and caches misses', async () => {
    const identitySk = generateSecretKey();
    const identityPk = getPublicKey(identitySk);
    const encryptionPk = getPublicKey(generateSecretKey());
    const event = finalizeEvent(
      { kind: 10044, created_at: 1, tags: [['n', encryptionPk]], content: '' },
      identitySk,
    );
    const getSpy = vi.spyOn(SimplePool.prototype, 'get').mockResolvedValue(event);

    await expect(fetchNip17EncryptionKey(identityPk)).resolves.toBe(encryptionPk);
    await expect(fetchNip17EncryptionKey(identityPk)).resolves.toBe(encryptionPk);
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledWith(
      expect.any(Array),
      { kinds: [10044], authors: [identityPk] },
      expect.any(Object),
    );

    clearNip17EncryptionKeyCache();
    getSpy.mockResolvedValueOnce(undefined as never);
    await expect(fetchNip17EncryptionKey(identityPk)).resolves.toBeNull();
    await expect(fetchNip17EncryptionKey(identityPk)).resolves.toBeNull();
    expect(getSpy).toHaveBeenCalledTimes(2);

    clearNip17EncryptionKeyCache();
    getSpy.mockResolvedValueOnce(
      finalizeEvent({ kind: 10050, created_at: 1, tags: [], content: '' }, identitySk),
    );
    await expect(fetchNip17EncryptionKey(identityPk)).resolves.toBeNull();
  });

  it('treats relay failures for kind 10044 as no encryption key', async () => {
    const identityPk = getPublicKey(generateSecretKey());
    vi.spyOn(SimplePool.prototype, 'get').mockRejectedValue(new Error('relay down'));
    await expect(fetchNip17EncryptionKey(identityPk)).resolves.toBeNull();
  });
});
