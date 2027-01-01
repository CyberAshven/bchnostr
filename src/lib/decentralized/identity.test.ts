import { describe, it, expect } from 'vitest';
import { nip19 } from 'nostr-tools';
import { extractIdentityValue, normalizePubkey } from './identity';

const PUBKEY = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const NPUB = nip19.npubEncode(PUBKEY);
const NPROFILE = nip19.nprofileEncode({ pubkey: PUBKEY, relays: ['wss://relay.example', 'bad'] });

describe('shared decentralized identity parsing', () => {
  it('normalizes hex, npub and nprofile public keys', () => {
    expect(normalizePubkey(PUBKEY.toUpperCase())).toBe(PUBKEY);
    expect(normalizePubkey(NPUB)).toBe(PUBKEY);
    expect(normalizePubkey(NPROFILE)).toBe(PUBKEY);
    expect(normalizePubkey('not-a-key')).toBeNull();
    expect(normalizePubkey('0'.repeat(64))).toBe('0'.repeat(64));
  });

  it('parses text identity forms and prefixes', () => {
    expect(extractIdentityValue(PUBKEY)).toEqual({ pubkey: PUBKEY, relays: [] });
    expect(extractIdentityValue(`nostr:${NPUB}`)).toEqual({ pubkey: PUBKEY, relays: [] });
    expect(extractIdentityValue(`nostr=${PUBKEY}`)).toEqual({ pubkey: PUBKEY, relays: [] });
    expect(extractIdentityValue(NPROFILE)).toEqual({
      pubkey: PUBKEY,
      relays: ['wss://relay.example'],
    });
    expect(extractIdentityValue(`nostr:${NPUB}`, 'alice')).toBeNull();
  });

  it('parses Namecoin-style nostr JSON and named entries', () => {
    expect(extractIdentityValue(JSON.stringify({ nostr: NPUB }))).toEqual({
      pubkey: PUBKEY,
      relays: [],
    });
    expect(extractIdentityValue({
      nostr: {
        names: { alice: PUBKEY },
        relays: { [PUBKEY]: ['wss://relay.alice.example', 42] },
      },
    }, 'alice')).toEqual({
      pubkey: PUBKEY,
      relays: ['wss://relay.alice.example'],
    });
    expect(extractIdentityValue({ nostr: { names: { _: OTHER } } }, 'alice')).toBeNull();
    expect(extractIdentityValue({ nostr: { pubkey: PUBKEY } }, 'alice')).toBeNull();
  });

  it('parses NIP-05 documents and single pubkey objects with relays', () => {
    expect(extractIdentityValue({
      names: { alice: PUBKEY },
      relays: { [PUBKEY]: ['wss://relay.example/'] },
    }, 'alice')).toEqual({
      pubkey: PUBKEY,
      relays: ['wss://relay.example/'],
    });
    expect(extractIdentityValue({ pubkey: OTHER, relays: ['wss://relay.other', 'ws://relay.ws'] })).toEqual({
      pubkey: OTHER,
      relays: ['wss://relay.other', 'ws://relay.ws'],
    });
    expect(extractIdentityValue({ pubkey: OTHER }, 'alice')).toBeNull();
  });

  it('rejects malformed values', () => {
    expect(extractIdentityValue('')).toBeNull();
    expect(extractIdentityValue('hello world')).toBeNull();
    expect(extractIdentityValue('{bad json')).toBeNull();
    expect(extractIdentityValue({ nostr: { pubkey: 'bad' } })).toBeNull();
    expect(extractIdentityValue(null)).toBeNull();
  });
});
