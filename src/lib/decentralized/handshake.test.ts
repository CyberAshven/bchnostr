import { afterEach, describe, it, expect, vi } from 'vitest';
import { nip19 } from 'nostr-tools';
import {
  buildDnsTxtQuery,
  describeHandshakeIdentifier,
  looksLikeHandshakeIdentifier,
  parseDnsTxtResponse,
  parseHandshakeIdentifier,
  parseRootTxtNostrRecord,
  parseWildrootNostrRecord,
  resolveHandshake,
  toBase64Url,
} from './handshake';

const PUBKEY = '33'.repeat(32);
const NPUB = nip19.npubEncode(PUBKEY);

function encodeDnsName(name: string): number[] {
  const out: number[] = [];
  for (const label of name.split('.')) {
    const bytes = new TextEncoder().encode(label);
    out.push(bytes.length, ...bytes);
  }
  out.push(0);
  return out;
}

function dnsResponse(name: string, txtRecords: string[], rcode = 0, compressed = true): Uint8Array {
  const header = [0, 0, 0x81, 0x80 | rcode, 0, 1, 0, txtRecords.length, 0, 0, 0, 0];
  const question = [...encodeDnsName(name), 0, 16, 0, 1];
  const answers: number[] = [];
  for (const text of txtRecords) {
    const bytes = new TextEncoder().encode(text);
    const rdata = [bytes.length, ...bytes];
    const owner = compressed ? [0xc0, 0x0c] : encodeDnsName(name);
    answers.push(...owner, 0, 16, 0, 1, 0, 0, 0, 60, (rdata.length >> 8) & 0xff, rdata.length & 0xff, ...rdata);
  }
  return Uint8Array.from([...header, ...question, ...answers]);
}

function mockDoh(handler: (name: string) => Uint8Array) {
  return vi.fn(async (url: string) => {
    const encoded = new URL(url).searchParams.get('dns') ?? '';
    const pad = '='.repeat((4 - encoded.length % 4) % 4);
    const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    // The question starts at byte 12: read labels until 0.
    let offset = 12;
    const labels: string[] = [];
    while (offset < bytes.length && bytes[offset]) {
      const len = bytes[offset];
      labels.push(new TextDecoder().decode(bytes.slice(offset + 1, offset + 1 + len)));
      offset += 1 + len;
    }
    const response = handler(labels.join('.'));
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      arrayBuffer: async () => response.buffer.slice(response.byteOffset, response.byteOffset + response.byteLength),
    } as unknown as Response;
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Handshake identifier and DNS helpers', () => {
  it('accepts only explicit Handshake forms', () => {
    expect(parseHandshakeIdentifier('alice/')).toEqual({
      hnsName: 'alice',
      apexName: 'alice',
      localPart: '_',
      displayName: 'alice',
    });
    expect(parseHandshakeIdentifier('alice.exist/')).toMatchObject({ hnsName: 'alice.exist' });
    expect(parseHandshakeIdentifier('alice.hns')).toMatchObject({ hnsName: 'alice' });
    expect(parseHandshakeIdentifier('alice@alice.hns')).toEqual({
      hnsName: 'alice.alice',
      apexName: 'alice',
      localPart: 'alice',
      displayName: 'alice@alice',
    });
    expect(parseHandshakeIdentifier('_@alice.hns')).toMatchObject({ hnsName: 'alice', localPart: '_' });
    expect(parseHandshakeIdentifier('hns:alice.exist')).toMatchObject({ hnsName: 'alice.exist' });
    expect(parseHandshakeIdentifier('alice')).toBeNull();
    expect(parseHandshakeIdentifier('alice@example.com')).toBeNull();
    expect(parseHandshakeIdentifier('example.eth')).toBeNull();
    expect(parseHandshakeIdentifier('a..b@alice.hns')).toBeNull();
    expect(parseHandshakeIdentifier(`${'a'.repeat(64)}@alice.hns`)).toBeNull();
    expect(parseHandshakeIdentifier(`${'a'.repeat(64)}/`)).toBeNull();
    expect(looksLikeHandshakeIdentifier('alice/')).toBe(true);
    expect(looksLikeHandshakeIdentifier('alice')).toBe(false);
    expect(describeHandshakeIdentifier('alice/')).toBe('Handshake name');
    expect(describeHandshakeIdentifier('alice@alice.hns')).toBe('Handshake NIP-05');
  });

  it('builds and parses DNS wire queries and TXT responses', () => {
    const query = buildDnsTxtQuery('_nostr.alice.exist');
    expect(query[0]).toBe(0);
    expect(query[2]).toBe(1);
    expect(query[4]).toBe(0);
    expect(query[5]).toBe(1);
    expect(query.slice(12, 32)).toEqual(Uint8Array.from([
      6, ...new TextEncoder().encode('_nostr'),
      5, ...new TextEncoder().encode('alice'),
      5, ...new TextEncoder().encode('exist'),
      0,
    ]));
    expect(toBase64Url(Uint8Array.from([0xfb, 0xff]))).toBe('-_8');

    const response = dnsResponse('_nostr.alice.exist', ['hello', 'world']);
    expect(parseDnsTxtResponse(response, '_nostr.alice.exist')).toEqual({
      rcode: 0,
      txt: ['hello', 'world'],
    });
    expect(parseDnsTxtResponse(dnsResponse('_nostr.alice.exist', [], 3), '_nostr.alice.exist'))
      .toEqual({ rcode: 3, txt: [] });
    expect(() => parseDnsTxtResponse(response, 'other.name')).toThrow(/does not match/);
    expect(() => parseDnsTxtResponse(Uint8Array.from([1, 2]))).toThrow();
    expect(() => buildDnsTxtQuery(`${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}`)).toThrow();
    expect(() => buildDnsTxtQuery('bad label/name')).toThrow();
    expect(buildDnsTxtQuery(`${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`)).toBeDefined();
    expect(() => buildDnsTxtQuery(`${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}.x`)).toThrow();
    expect(() => parseDnsTxtResponse(new Uint8Array(70 * 1024))).toThrow(/too large/);
  });

  it('parses wildroot _nostr records across TXT strings', () => {
    const fields = [
      'v=nostr1;pubkey=' + PUBKEY.toUpperCase(),
      'epoch=7;relay=wss://social.hns.one/',
      'wss://social.hns.one;relay=wss://relay.example;receipt=abc',
    ];
    expect(parseWildrootNostrRecord(fields)).toEqual({
      pubkey: PUBKEY,
      relays: ['wss://social.hns.one', 'wss://relay.example'],
      epoch: 7,
    });
    expect(typeof parseWildrootNostrRecord(['v=nostr2;pubkey=' + PUBKEY + ';epoch=1'])).toBe('string');
    expect(typeof parseWildrootNostrRecord(['v=nostr1;epoch=1'])).toBe('string');
    expect(typeof parseWildrootNostrRecord(['v=nostr1;pubkey=' + PUBKEY])).toBe('string');
  });

  it('parses Nostr.Name root TXT forms including named entries', () => {
    expect(parseRootTxtNostrRecord([`nostr:${NPUB}`])).toEqual({ pubkey: PUBKEY, relays: [] });
    expect(parseRootTxtNostrRecord([`nostr=${PUBKEY}`])).toEqual({ pubkey: PUBKEY, relays: [] });
    expect(parseRootTxtNostrRecord([NPUB])).toEqual({ pubkey: PUBKEY, relays: [] });
    expect(parseRootTxtNostrRecord([`nostr1:${NPUB}`, 'nostrname1:alice'], 'alice')).toEqual({
      pubkey: PUBKEY,
      relays: [],
    });
    expect(parseRootTxtNostrRecord([`nostr1:${NPUB}`, 'nostrname1:alice'], '_')).toBeNull();
    expect(parseRootTxtNostrRecord(['spf text'])).toBeNull();
    expect(parseRootTxtNostrRecord([`nostr1:${PUBKEY}`, 'nostrname1:other'], 'alice')).toBeNull();
  });
});

describe('Handshake resolver over Handshake DoH', () => {
  it('resolves a wildroot _nostr record', async () => {
    const record = `v=nostr1;pubkey=${PUBKEY};epoch=7;relay=wss://social.hns.one`;
    vi.stubGlobal('fetch', mockDoh((name) => {
      if (name === '_nostr.alice.exist') return dnsResponse(name, [record]);
      return dnsResponse(name, [], 3);
    }));
    const out = await resolveHandshake('alice.exist/');
    expect(out).toMatchObject({
      status: 'success',
      provider: 'handshake',
      providerLabel: 'Handshake',
      pubkey: PUBKEY,
      relays: ['wss://social.hns.one'],
      name: 'alice.exist',
    });
  });

  it('falls back to the root TXT record and skips ENS1 _nostr records', async () => {
    vi.stubGlobal('fetch', mockDoh((name) => {
      if (name === '_nostr.alice.exist') return dnsResponse(name, ['ENS1 0xabc 0xdef https://hns.id/ccip']);
      if (name === 'alice.exist') return dnsResponse(name, [`nostr:${NPUB}`]);
      return dnsResponse(name, [], 3);
    }));
    const out = await resolveHandshake('alice.exist/');
    expect(out).toMatchObject({ status: 'success', pubkey: PUBKEY, relays: [] });
  });

  it('skips the _nostr lookup for a long name and still resolves its root TXT', async () => {
    const longName = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(59)}`;
    expect(longName).toHaveLength(251);
    const asked: string[] = [];
    vi.stubGlobal('fetch', mockDoh((name) => {
      asked.push(name);
      if (name === longName) return dnsResponse(name, [`nostr:${NPUB}`]);
      return dnsResponse(name, [], 3);
    }));
    const out = await resolveHandshake(`${longName}/`);
    expect(out).toMatchObject({ status: 'success', pubkey: PUBKEY });
    expect(asked).toEqual([longName]);
  });

  it('resolves a named root TXT entry at the Handshake apex', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', mockDoh((name) => {
      asked.push(name);
      if (name === 'exist') return dnsResponse(name, [`nostr1:${NPUB}`, 'nostrname1:carol']);
      return dnsResponse(name, [], 3);
    }));
    const out = await resolveHandshake('carol@exist.hns');
    expect(out).toMatchObject({ status: 'success', pubkey: PUBKEY, localPart: 'carol' });
    expect(asked).toContain('_nostr.carol.exist');
    expect(asked).toContain('exist');
    expect(asked).not.toContain('_nostr.exist');
  });

  it('reports not found, no field, malformed records and unreachable DoH', async () => {
    vi.stubGlobal('fetch', mockDoh((name) => dnsResponse(name, [], 3)));
    await expect(resolveHandshake('missing/')).resolves.toMatchObject({
      status: 'name-not-found',
      provider: 'handshake',
    });

    vi.stubGlobal('fetch', mockDoh((name) => {
      if (name.startsWith('_nostr.')) return dnsResponse(name, [], 3);
      return dnsResponse(name, ['v=spf1 -all']);
    }));
    await expect(resolveHandshake('nofield/')).resolves.toMatchObject({ status: 'no-nostr-field' });

    vi.stubGlobal('fetch', mockDoh((name) => {
      if (name.startsWith('_nostr.')) return dnsResponse(name, ['v=nostr1;epoch=7']);
      return dnsResponse(name, ['v=spf1 -all']);
    }));
    await expect(resolveHandshake('bad/')).resolves.toMatchObject({ status: 'malformed-record' });

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await expect(resolveHandshake('alice/')).resolves.toMatchObject({
      status: 'servers-unreachable',
      provider: 'handshake',
    });
    await expect(resolveHandshake('alice@example.com')).resolves.toMatchObject({
      status: 'not-a-decentralized-name',
    });
  });
});
