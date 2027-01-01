import { describe, it, expect, vi } from 'vitest';
import { recoverTipWalletFromRelays } from './tipWalletBackup';

const WIF = 'L' + '1'.repeat(51);
const signer = (decrypt: (pubkey: string, ciphertext: string) => Promise<string>) => ({
  getPublicKey: vi.fn().mockResolvedValue('pubkey'),
  nip44: { decrypt },
});

describe('recoverTipWalletFromRelays', () => {
  it('returns null when relays answered and no backup exists', async () => {
    const result = await recoverTipWalletFromRelays({
      signer: signer(vi.fn()),
      relays: ['wss://relay.example'],
      query: async () => ({ event: null, relaysResponded: 2 }),
    });
    expect(result).toBeNull();
  });

  it('throws when no relay answered', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn()),
      relays: ['wss://relay.example'],
      query: async () => ({ event: null, relaysResponded: 0 }),
    })).rejects.toThrow(/No relay answered/);
  });

  it('throws when a backup exists but decryption is refused', async () => {
    const decrypt = vi.fn().mockRejectedValue(new Error('user declined'));
    await expect(recoverTipWalletFromRelays({
      signer: signer(decrypt),
      relays: ['wss://relay.example'],
      query: async () => ({
        event: { content: 'ciphertext', created_at: 1 },
        relaysResponded: 1,
      }),
    })).rejects.toThrow(/could not be decrypted/);
    expect(decrypt).toHaveBeenCalledWith('pubkey', 'ciphertext');
  });

  it('throws when a backup exists and the signer cannot decrypt', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: { getPublicKey: vi.fn().mockResolvedValue('pubkey') },
      relays: ['wss://relay.example'],
      query: async () => ({
        event: { content: 'ciphertext', created_at: 1 },
        relaysResponded: 1,
      }),
    })).rejects.toThrow(/cannot decrypt/);
  });

  it('returns the WIF when a backup decrypts', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn().mockResolvedValue(WIF)),
      relays: ['wss://relay.example'],
      query: async () => ({
        event: { content: 'ciphertext', created_at: 1 },
        relaysResponded: 1,
      }),
    })).resolves.toBe(WIF);
  });

  it('returns null for the deleted marker', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn().mockResolvedValue('__DELETED__')),
      relays: ['wss://relay.example'],
      query: async () => ({
        event: { content: 'ciphertext', created_at: 1 },
        relaysResponded: 1,
      }),
    })).resolves.toBeNull();
  });

  it('throws for a malformed WIF instead of creating a new wallet', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn().mockResolvedValue('not-a-wif')),
      relays: ['wss://relay.example'],
      query: async () => ({
        event: { content: 'ciphertext', created_at: 1 },
        relaysResponded: 1,
      }),
    })).rejects.toThrow(/invalid format/);
  });

  const fiveRelays = [
    'wss://relay1.example',
    'wss://relay2.example',
    'wss://relay3.example',
    'wss://relay4.example',
    'wss://relay5.example',
  ];

  it('throws when only 1 of 5 relays answered and no backup was found', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn()),
      relays: fiveRelays,
      query: async () => ({ event: null, relaysResponded: 1 }),
    })).rejects.toThrow(/Not enough relays answered.*retry/i);
  });

  it('returns null when 3 of 5 relays answered and no backup was found', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn()),
      relays: fiveRelays,
      query: async () => ({ event: null, relaysResponded: 3 }),
    })).resolves.toBeNull();
  });

  it('throws when 2 of 5 relays answered and no backup was found', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn()),
      relays: fiveRelays,
      query: async () => ({ event: null, relaysResponded: 2 }),
    })).rejects.toThrow(/Not enough relays answered.*retry/i);
  });

  it('returns null when one configured relay answers and no backup was found', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn()),
      relays: ['wss://relay.example'],
      query: async () => ({ event: null, relaysResponded: 1 }),
    })).resolves.toBeNull();
  });

  it('throws when the deleted marker comes from only 1 of 5 relays', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn().mockResolvedValue('__DELETED__')),
      relays: fiveRelays,
      query: async () => ({
        event: { content: 'ciphertext', created_at: 1 },
        relaysResponded: 1,
      }),
    })).rejects.toThrow(/Not enough relays answered.*retry/i);
  });

  it('returns null for the deleted marker when enough relays answered', async () => {
    await expect(recoverTipWalletFromRelays({
      signer: signer(vi.fn().mockResolvedValue('__DELETED__')),
      relays: fiveRelays,
      query: async () => ({
        event: { content: 'ciphertext', created_at: 1 },
        relaysResponded: 3,
      }),
    })).resolves.toBeNull();
  });
});
