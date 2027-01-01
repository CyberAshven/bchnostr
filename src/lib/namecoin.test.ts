import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  buildNameIndexScript,
  describeNamecoinIdentifier,
  electrumScriptHash,
  extractNostrIdentity,
  looksLikeNamecoinIdentifier,
  parseNamecoinIdentifier,
  parseNameFromTx,
  parseNameScript,
  resolveNamecoin,
} from './namecoin';

const PUBKEY = '43185edecb675892824b1a37a57f3e407fbde2eda7201a3829b8cf4ba7c5b4f0';
const OTHER = 'df5bcaba9e74cc1764c9773ae160299dde5acf79416e2c96758dba225e6707cc';

function pushBytes(data: Uint8Array): Uint8Array {
  if (data.length < 0x4c) return Uint8Array.from([data.length, ...data]);
  return Uint8Array.from([0x4c, data.length, ...data]);
}

function nameUpdateScript(name: string, value: string): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const valueBytes = new TextEncoder().encode(value);
  return Uint8Array.from([0x53, ...pushBytes(nameBytes), ...pushBytes(valueBytes)]);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('Namecoin identifier detection', () => {
  it('accepts the documented identifier shapes', () => {
    for (const input of [
      'alice@example.bit',
      '_@example.bit',
      'example.bit',
      'd/example',
      'id/alice',
      'nostr:id/alice',
      'NOSTR:ALICE@EXAMPLE.BIT',
    ]) {
      expect(looksLikeNamecoinIdentifier(input), input).toBe(true);
    }
  });

  it('rejects ordinary searches', () => {
    for (const input of ['', 'bitcoin cash', 'npub1abc', 'alice@example.com', 'nostr:note1abc']) {
      expect(looksLikeNamecoinIdentifier(input), input).toBe(false);
    }
  });

  it('describes identifiers', () => {
    expect(describeNamecoinIdentifier('id/alice')).toBe('Namecoin identity');
    expect(describeNamecoinIdentifier('d/example')).toBe('Namecoin domain');
    expect(describeNamecoinIdentifier('alice@example.bit')).toBe('Namecoin NIP-05');
    expect(describeNamecoinIdentifier('example.bit')).toBe('Namecoin domain');
  });

  it('parses identifier shapes into name and local part', () => {
    expect(parseNamecoinIdentifier('alice@example.bit')).toEqual({
      namecoinName: 'd/example',
      localPart: 'alice',
      namespace: 'DOMAIN',
    });
    expect(parseNamecoinIdentifier('_@example.bit')).toEqual({
      namecoinName: 'd/example',
      localPart: '_',
      namespace: 'DOMAIN',
    });
    expect(parseNamecoinIdentifier('example.bit')).toEqual({
      namecoinName: 'd/example',
      localPart: '_',
      namespace: 'DOMAIN',
    });
    expect(parseNamecoinIdentifier('d/example')).toEqual({
      namecoinName: 'd/example',
      localPart: '_',
      namespace: 'DOMAIN',
    });
    expect(parseNamecoinIdentifier('nostr:id/alice')).toEqual({
      namecoinName: 'id/alice',
      localPart: '_',
      namespace: 'IDENTITY',
    });
    expect(parseNamecoinIdentifier('not-a-name')).toBeNull();
  });
});

describe('Namecoin script helpers', () => {
  it('hashes the canonical name index script like ElectrumX', async () => {
    const script = buildNameIndexScript('id/mstrofnone');
    await expect(electrumScriptHash(script)).resolves.toBe(
      'e296ccecd81d5a7eb4b8bd157697009eb4bcf992761a27070098920e576c0174',
    );
  });

  it('parses a name update output script', () => {
    const value = JSON.stringify({ nostr: PUBKEY });
    const parsed = parseNameScript(nameUpdateScript('id/alice', value));
    expect(parsed).toEqual({ name: 'id/alice', value });
  });

  it('parses the matching output from a transaction', () => {
    const value = JSON.stringify({ nostr: PUBKEY });
    const hex = toHex(nameUpdateScript('id/alice', value));
    expect(parseNameFromTx('id/alice', { vout: [{ scriptPubKey: { hex } }] })).toEqual({
      name: 'id/alice',
      value,
    });
    expect(parseNameFromTx('id/bob', { vout: [{ scriptPubKey: { hex } }] })).toBeNull();
  });

  it('ignores malformed or unrelated outputs', () => {
    expect(parseNameFromTx('id/alice', {})).toBeNull();
    expect(parseNameFromTx('id/alice', { vout: [{ scriptPubKey: { hex: '76a914' } }] })).toBeNull();
    expect(parseNameFromTx('id/alice', { vout: [{ scriptPubKey: { hex: '53ff' } }] })).toBeNull();
  });
});

describe('Namecoin value to nostr identity', () => {
  it('resolves the simple string form for the root', () => {
    const parsed = parseNamecoinIdentifier('example.bit')!;
    expect(extractNostrIdentity({ nostr: PUBKEY }, parsed)).toEqual({
      pubkey: PUBKEY,
      relays: [],
      name: 'd/example',
      localPart: '_',
    });
  });

  it('does not resolve a local part from the simple string form', () => {
    const parsed = parseNamecoinIdentifier('alice@example.bit')!;
    expect(extractNostrIdentity({ nostr: PUBKEY }, parsed)).toBeNull();
  });

  it('resolves single pubkey with relays', () => {
    const parsed = parseNamecoinIdentifier('example.bit')!;
    expect(extractNostrIdentity({
      nostr: { pubkey: PUBKEY, relays: ['wss://relay.testls.bit/', 42] },
    }, parsed)).toEqual({
      pubkey: PUBKEY,
      relays: ['wss://relay.testls.bit/'],
      name: 'd/example',
      localPart: '_',
    });
  });

  it('resolves named entries and their relay map', () => {
    const parsed = parseNamecoinIdentifier('alice@example.bit')!;
    expect(extractNostrIdentity({
      nostr: {
        names: { alice: PUBKEY },
        relays: { [PUBKEY]: ['wss://relay.alice.example/'] },
      },
    }, parsed)).toEqual({
      pubkey: PUBKEY,
      relays: ['wss://relay.alice.example/'],
      name: 'd/example',
      localPart: 'alice',
    });
  });

  it('never falls back to the root identity for a non-root name', () => {
    const parsed = parseNamecoinIdentifier('alice@example.bit')!;
    expect(extractNostrIdentity({
      nostr: { names: { _: OTHER } },
    }, parsed)).toBeNull();
  });

  it('resolves identity namespace values', () => {
    const parsed = parseNamecoinIdentifier('id/alice')!;
    expect(extractNostrIdentity({ nostr: { pubkey: PUBKEY } }, parsed)).toEqual({
      pubkey: PUBKEY,
      relays: [],
      name: 'id/alice',
      localPart: '_',
    });
    expect(extractNostrIdentity({ nostr: PUBKEY }, parsed)).toEqual({
      pubkey: PUBKEY,
      relays: [],
      name: 'id/alice',
      localPart: '_',
    });
  });

  it('returns null when there is no nostr field or the key is invalid', () => {
    const parsed = parseNamecoinIdentifier('example.bit')!;
    expect(extractNostrIdentity({ ip: '127.0.0.1' }, parsed)).toBeNull();
    expect(extractNostrIdentity({ nostr: 'not-a-key' }, parsed)).toBeNull();
    expect(extractNostrIdentity(null, parsed)).toBeNull();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Namecoin lookup cancellation', () => {
  it('aborts an in-flight ElectrumX call promptly', async () => {
    let sent = 0;
    let closed = 0;
    let sockets = 0;
    class FakeWebSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 0;
      onopen: ((event: unknown) => void) | null = null;
      onclose: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      constructor(public url: string) {
        sockets += 1;
        setTimeout(() => {
          this.readyState = FakeWebSocket.OPEN;
          this.onopen?.({});
        }, 0);
      }
      send() {
        sent += 1;
        // Never answer so only abort or the read timeout can settle the call.
      }
      close() {
        closed += 1;
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.({});
      }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const controller = new AbortController();
    const started = Date.now();
    const pending = resolveNamecoin('id/alice', controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(pending).resolves.toEqual({
      status: 'network-error',
      message: 'aborted',
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(sent).toBe(1);
    expect(closed).toBeGreaterThan(0);

    // A new lookup after abort starts fresh work instead of joining the old entry.
    const secondController = new AbortController();
    const second = resolveNamecoin('id/alice', secondController.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sockets).toBe(2);
    expect(sent).toBe(2);
    secondController.abort();
    await expect(second).resolves.toEqual({ status: 'network-error', message: 'aborted' });
  });
});
