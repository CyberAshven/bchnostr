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
  NOSTR_CASHACCOUNT_EXTENSION,
  NOSTR_NIP06_EXTENSION,
  NOSTR_WALLET_KEY_EXTENSION,
  parseNip06Path,
  parseNostrCashAccountExtension,
  parseNostrNip06Extension,
  parseNostrWalletKeyExtension,
  resolveWalletNostrIdentity,
  validateSignedEvent,
  walletReadyHasXpubPaths,
} from './nip06';

const PUBKEY = '43185edecb675892824b1a37a57f3e407fbde2eda7201a3829b8cf4ba7c5b4f0';
const CATEGORY = 'ab'.repeat(32);
const CASHACCOUNT = {
  network: 'mainnet',
  category: CATEGORY,
  rotation: 0,
  pubkey: PUBKEY,
};

function walletReady(
  extension: unknown,
  where: 'session' | 'top' = 'session',
  extensions?: Record<string, unknown>,
) {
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
        extensions: extensions ?? (where === 'session'
          ? { [NOSTR_NIP06_EXTENSION]: extension }
          : {}),
      },
    },
    public_key: '11'.repeat(32),
    secret: '22'.repeat(8),
    ...(where === 'top' && !extensions
      ? { extensions: { [NOSTR_NIP06_EXTENSION]: extension } }
      : {}),
  };
  return base;
}

function walletReadyWithPaths(paths: unknown) {
  return {
    action: 'wallet_ready',
    time: Math.floor(Date.now() / 1000),
    wallet_name: 'Test Wallet',
    wallet_icon: '',
    dapp_discovered: false,
    supported_protocols: ['hdwalletv1'],
    session: {
      hdwalletv1: {
        paths,
        extensions: { [NOSTR_NIP06_EXTENSION]: { pubkey: PUBKEY } },
      },
    },
    public_key: '11'.repeat(32),
    secret: '22'.repeat(8),
  };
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

  it('accepts standard NIP-06 account paths for separate personas', () => {
    expect(parseNip06Path("m/44'/1237'/0'/0/0")).toEqual({
      path: "m/44'/1237'/0'/0/0",
      accountIndex: 0,
    });
    expect(parseNip06Path("m/44'/1237'/1'/0/0")).toEqual({
      path: "m/44'/1237'/1'/0/0",
      accountIndex: 1,
    });
    expect(parseNip06Path("m/44'/1237'/2147483647'/0/0")).toEqual({
      path: "m/44'/1237'/2147483647'/0/0",
      accountIndex: 2147483647,
    });
    expect(parseNostrNip06Extension(walletReady({
      pubkey: PUBKEY,
      path: "m/44'/1237'/1'/0/0",
    }))).toEqual({ pubkey: PUBKEY, path: "m/44'/1237'/1'/0/0" });

    for (const bad of [
      "m/44'/1237'/-1'/0/0",
      "m/44'/1237'/01'/0/0",
      "m/44'/1237'/2147483648'/0/0",
      "m/44'/1237'/1'/0/1",
      "m/44'/1237'/1/0/0",
      "m/44'/1237'/1h/0/0",
      "44'/1237'/1'/0/0",
      "m/44'/1237'/1'/0/0/0",
    ]) {
      expect(parseNip06Path(bad)).toBeNull();
    }
    expect(parseNostrNip06Extension(walletReady({
      pubkey: PUBKEY,
      path: "m/44'/1237'/2147483648'/0/0",
    }))).toBeNull();
  });

  it('parses a dedicated wallet key extension and prefers it over NIP-06', () => {
    const dedicated = walletReady(
      { pubkey: PUBKEY },
      'session',
      { [NOSTR_WALLET_KEY_EXTENSION]: { pubkey: PUBKEY } },
    );
    expect(parseNostrWalletKeyExtension(dedicated)).toEqual({ pubkey: PUBKEY });
    expect(resolveWalletNostrIdentity(dedicated)).toEqual({
      pubkey: PUBKEY,
      source: 'dedicated',
      path: null,
      accountIndex: null,
      cashAccount: null,
    });

    const both = walletReady(
      { pubkey: PUBKEY },
      'session',
      {
        [NOSTR_NIP06_EXTENSION]: { pubkey: PUBKEY, path: "m/44'/1237'/3'/0/0" },
        [NOSTR_WALLET_KEY_EXTENSION]: { pubkey: PUBKEY },
      },
    );
    expect(resolveWalletNostrIdentity(both)).toEqual({
      pubkey: PUBKEY,
      source: 'dedicated',
      path: null,
      accountIndex: null,
      cashAccount: null,
    });

    const nip06 = resolveWalletNostrIdentity(walletReady({
      pubkey: PUBKEY,
      path: "m/44'/1237'/3'/0/0",
    }));
    expect(nip06).toEqual({
      pubkey: PUBKEY,
      source: 'nip06',
      path: "m/44'/1237'/3'/0/0",
      accountIndex: 3,
      cashAccount: null,
    });

    // A dedicated key must not carry a seed derivation path.
    expect(parseNostrWalletKeyExtension(walletReady(
      { pubkey: PUBKEY },
      'session',
      { [NOSTR_WALLET_KEY_EXTENSION]: { pubkey: PUBKEY, path: NIP06_IDENTITY_PATH } },
    ))).toBeNull();
    expect(parseNostrWalletKeyExtension(walletReady(
      { pubkey: PUBKEY },
      'session',
      { [NOSTR_WALLET_KEY_EXTENSION]: { pubkey: '0'.repeat(64) } },
    ))).toBeNull();
  });

  it('parses a nostr_cashaccount extension and validates its binding fields', () => {
    const msg = walletReady(
      undefined,
      'session',
      { [NOSTR_CASHACCOUNT_EXTENSION]: CASHACCOUNT },
    );
    expect(parseNostrCashAccountExtension(msg)).toEqual(CASHACCOUNT);
    expect(resolveWalletNostrIdentity(msg)).toEqual({
      pubkey: PUBKEY,
      source: 'cashaccount',
      path: null,
      accountIndex: null,
      cashAccount: CASHACCOUNT,
    });

    // A dedicated key still wins for generic sign-in, while cashaccount wins over nip06.
    const withDedicated = walletReady(
      undefined,
      'session',
      {
        [NOSTR_CASHACCOUNT_EXTENSION]: CASHACCOUNT,
        [NOSTR_WALLET_KEY_EXTENSION]: { pubkey: PUBKEY },
      },
    );
    expect(resolveWalletNostrIdentity(withDedicated)?.source).toBe('dedicated');
    const withNip06 = walletReady(
      undefined,
      'session',
      {
        [NOSTR_CASHACCOUNT_EXTENSION]: CASHACCOUNT,
        [NOSTR_NIP06_EXTENSION]: { pubkey: PUBKEY },
      },
    );
    expect(resolveWalletNostrIdentity(withNip06)?.source).toBe('cashaccount');

    for (const bad of [
      { ...CASHACCOUNT, path: "m/44'/1237'/0'/0/0" },
      { ...CASHACCOUNT, network: '' },
      { ...CASHACCOUNT, network: 'bad network' },
      { ...CASHACCOUNT, category: 'not-a-category' },
      { ...CASHACCOUNT, category: '0'.repeat(64) },
      { ...CASHACCOUNT, rotation: -1 },
      { ...CASHACCOUNT, rotation: 1.5 },
      { ...CASHACCOUNT, rotation: '0' },
      { ...CASHACCOUNT, rotation: 0x80000000 },
      { ...CASHACCOUNT, pubkey: '0'.repeat(64) },
      { ...CASHACCOUNT, pubkey: 'not-a-key' },
    ]) {
      expect(parseNostrCashAccountExtension(walletReady(
        undefined,
        'session',
        { [NOSTR_CASHACCOUNT_EXTENSION]: bad },
      ))).toBeNull();
    }
  });

  it('detects xpub paths in a wallet_ready session', () => {
    expect(walletReadyHasXpubPaths(walletReady({ pubkey: PUBKEY }))).toBe(false);
    expect(walletReadyHasXpubPaths(walletReadyWithPaths([]))).toBe(false);
    expect(walletReadyHasXpubPaths(walletReadyWithPaths(undefined))).toBe(false);
    expect(walletReadyHasXpubPaths(walletReadyWithPaths([
      { name: 'receive', xpub: 'xpub-test' },
    ]))).toBe(true);
    expect(walletReadyHasXpubPaths(walletReadyWithPaths('not-an-array'))).toBe(true);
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
