import { describe, it, expect } from 'vitest';
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools';
import {
  NIP06_IDENTITY_PATH,
  NOSTR_NIP06_EXTENSION,
  parseNostrNip06Extension,
  validateSignedEvent,
} from './nip06';

const PUBKEY = '43185edecb675892824b1a37a57f3e407fbde2eda7201a3829b8cf4ba7c5b4f0';

function walletReady(extension: unknown, where: 'session' | 'top' = 'session') {
  const base = {
    action: 'wallet_ready',
    time: Math.floor(Date.now() / 1000),
    wallet_name: 'Test Wallet',
    wallet_icon: '',
    dapp_discovered: false,
    supported_protocols: ['hdwalletv1'],
    session: {
      hdwalletv1: {
        paths: [],
        ...(where === 'session'
          ? { extensions: { [NOSTR_NIP06_EXTENSION]: extension } }
          : {}),
      },
    },
    public_key: '11'.repeat(32),
    secret: '22'.repeat(8),
    ...(where === 'top'
      ? { extensions: { [NOSTR_NIP06_EXTENSION]: extension } }
      : {}),
  };
  return base;
}

describe('WizardConnect nostr_nip06 extension parsing', () => {
  it('uses the standard NIP-06 path', () => {
    expect(NIP06_IDENTITY_PATH).toBe("m/44'/1237'/0'/0/0");
  });

  it('reads a valid session extension', () => {
    expect(parseNostrNip06Extension(walletReady({ pubkey: PUBKEY }))).toEqual({
      pubkey: PUBKEY,
      path: NIP06_IDENTITY_PATH,
    });
  });

  it('reads a valid top-level extension and lowercases the pubkey', () => {
    expect(parseNostrNip06Extension(walletReady({ pubkey: PUBKEY.toUpperCase() }, 'top'))).toEqual({
      pubkey: PUBKEY,
      path: NIP06_IDENTITY_PATH,
    });
  });

  it('rejects missing, malformed or non-NIP-06 extensions', () => {
    expect(parseNostrNip06Extension(walletReady(undefined))).toBeNull();
    expect(parseNostrNip06Extension(walletReady({ pubkey: 'not-a-key' }))).toBeNull();
    expect(parseNostrNip06Extension(walletReady({ pubkey: '0'.repeat(64) }))).toBeNull();
    expect(parseNostrNip06Extension(walletReady({
      pubkey: PUBKEY,
      path: "m/44'/145'/0'/0/0",
    }))).toBeNull();
  });
});

describe('WizardConnect signed event validation', () => {
  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  const unsigned: UnsignedEvent = {
    pubkey,
    kind: 1,
    created_at: 1_700_000_000,
    tags: [['t', 'bchnostr']],
    content: 'hello from a NIP-06 identity',
  };
  const signed = finalizeEvent(unsigned, secretKey) as Event;

  it('accepts the exact event signed by the connected identity', () => {
    expect(validateSignedEvent(unsigned, { event: signed })).toMatchObject({
      id: signed.id,
      pubkey,
      content: unsigned.content,
    });
  });

  it('rejects an event the wallet changed', () => {
    expect(() => validateSignedEvent(unsigned, {
      event: { ...signed, content: 'changed' },
    })).toThrow(/changed the event content/);
    expect(() => validateSignedEvent(unsigned, {
      event: { ...signed, tags: [['t', 'other']] },
    })).toThrow(/changed the event content/);
  });

  it('rejects a response signed by another key', () => {
    expect(() => validateSignedEvent(unsigned, {
      event: { ...signed, pubkey: '33'.repeat(32) },
    })).toThrow(/different pubkey/);
  });

  it('rejects an invalid signature or malformed response', () => {
    expect(() => validateSignedEvent(unsigned, {
      event: { ...signed, sig: '00'.repeat(64) },
    })).toThrow(/invalid signature/);
    expect(() => validateSignedEvent(unsigned, {})).toThrow(/invalid signed event/);
    expect(() => validateSignedEvent(unsigned, { event: { id: 'x' } })).toThrow(/invalid signed event/);
  });

  it('rejects an event whose content changed after signing', () => {
    expect(() => validateSignedEvent(unsigned, {
      event: { ...signed, content: 'hello from a NIP-06 identity!' },
    })).toThrow(/changed the event content/);
  });
});
