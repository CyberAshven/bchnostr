import { describe, expect, it, vi } from 'vitest';
import { generateSecretKey, getEventHash, getPublicKey, type Event, type UnsignedEvent } from 'nostr-tools';
import { createNsecSigner } from './nsecSigner';
import {
  clearRelayInfoCache, fetchRelayInfoWith, normalizeRelayInfo, relayInfoHttpUrl,
} from './nip11';
import { checkEventPow, countLeadingZeroBits, getEventPow, mineEventPow, readNonceTag } from './nip13';
import { buildReplySubjectTag, buildSubjectTag, getSubject } from './nip14';
import { buildCustomEmojiTag, parseCustomEmojiTags, splitCustomEmoji } from './nip30';
import { buildContentWarningTags, getContentWarning, isSensitiveContent } from './nip36';
import { createDraftWrap, createPrivateRelayList, decryptDraftWrap, decryptPrivateRelayList, DRAFT_CHECKPOINT_KIND, DRAFT_WRAP_KIND, PRIVATE_RELAY_LIST_KIND } from './nip37';
import { addPubkeyToHll, aggregateCountResponses, estimateHll, getHllOffset, HLL_REGISTERS, mergeHll, parseCountMessage, parseHll } from './nip45';
import { exportNcryptsec, importNcryptsec, isNcryptsec } from './nip49';
import { ALL_RELAYS, buildVanishTemplate, getVanishRelays, isGlobalVanish } from './nip62';
import { isEoseComplete, parseEoseMessage, shouldPaginate } from './nip67';
import { buildProtectedTag, isProtectedEvent } from './nip70';

describe('NIP-11 relay information', () => {
  it('maps ws/wss relay URLs to HTTP(S) preserving path and query', () => {
    expect(relayInfoHttpUrl('wss://relay.example.com/nostr?x=1')).toBe('https://relay.example.com/nostr?x=1');
    expect(relayInfoHttpUrl('ws://localhost:8080')).toBe('http://localhost:8080/');
    expect(() => relayInfoHttpUrl('https://relay.example.com')).toThrow(/ws:\/\/ or wss:\/\//);
  });

  it('sends Accept application/nostr+json and normalizes the response', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toEqual({ Accept: 'application/nostr+json' });
      return new Response(JSON.stringify({
        name: 'Test Relay',
        supported_nips: [1, 11, 'bad', 50, -1],
        limitation: { max_limit: 500, auth_required: true, unknown: 1 },
        custom: 'kept',
      }), { status: 200 });
    });
    const info = await fetchRelayInfoWith('wss://relay.example.com', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith('https://relay.example.com/', expect.anything());
    expect(info.name).toBe('Test Relay');
    expect(info.supported_nips).toEqual([1, 11, 50]);
    expect(info.limitation).toEqual({ max_limit: 500, auth_required: true });
    expect(info.custom).toBe('kept');
  });

  it('fails explicitly on non-object or HTTP error documents', async () => {
    const notObject = vi.fn(async () => new Response('[]', { status: 200 }));
    await expect(fetchRelayInfoWith('wss://relay.example.com', notObject)).rejects.toThrow(/not a JSON object/);
    const forbidden = vi.fn(async () => new Response('no', { status: 403 }));
    await expect(fetchRelayInfoWith('wss://relay.example.com', forbidden)).rejects.toThrow(/HTTP 403/);
    expect(() => normalizeRelayInfo(null)).toThrow();
    clearRelayInfoCache();
  });
});

describe('NIP-13 proof of work', () => {
  const exampleId = '000006d8c378af1779d2feebc7603a125d99eca0ccf1085959b307f64e5dd358';

  it('counts leading zero bits from hex ids', () => {
    expect(countLeadingZeroBits(exampleId)).toBe(21);
    expect(countLeadingZeroBits('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff')).toBe(0);
    expect(countLeadingZeroBits('0000000000000000000000000000000000000000000000000000000000000000')).toBe(256);
    expect(getEventPow({ id: 'not-hex' })).toBe(0);
  });

  it('validates committed nonce targets and rejects missing or weak commitments', () => {
    const base = { tags: [['nonce', '776797', '20']], id: exampleId };
    expect(checkEventPow(base).valid).toBe(true);
    expect(checkEventPow(base, 22).valid).toBe(false);
    expect(checkEventPow({ ...base, tags: [['nonce', '776797']] }).valid).toBe(false);
    expect(readNonceTag([['nonce', 'abc', '20']])).toBeNull();
    expect(readNonceTag([['nonce', '1', '999']])).toBeNull();
  });

  it('mines an event to the requested difficulty without mutating input', async () => {
    const unsigned: UnsignedEvent = {
      kind: 1,
      pubkey: 'a'.repeat(64),
      created_at: 1700000000,
      tags: [['t', 'test']],
      content: 'hello pow',
    };
    const mined = await mineEventPow(unsigned, 8, { refreshTimestamp: false, yieldEvery: 10 });
    expect(unsigned.tags).toEqual([['t', 'test']]);
    expect(getEventPow(mined)).toBeGreaterThanOrEqual(8);
    expect(checkEventPow(mined).valid).toBe(true);
    expect(mined.id).toBe(getEventHash(mined));
  });

  it('fails cleanly on timeout or abort instead of returning an unmet target', async () => {
    const unsigned: UnsignedEvent = {
      kind: 1,
      pubkey: 'a'.repeat(64),
      created_at: 1700000000,
      tags: [],
      content: 'never mined',
    };
    await expect(mineEventPow(unsigned, 16, { timeoutMs: -1, refreshTimestamp: false })).rejects.toThrow(/timed out/);
    const controller = new AbortController();
    controller.abort();
    await expect(mineEventPow(unsigned, 16, { signal: controller.signal })).rejects.toThrow(/cancelled/);
  });
});

describe('NIP-14 subject', () => {
  it('reads, trims and builds subject tags', () => {
    expect(getSubject([['subject', '  Weekly update\n']])).toBe('Weekly update');
    expect(getSubject([['subject', '   ']])).toBeNull();
    expect(buildSubjectTag('Hello')).toEqual(['subject', 'Hello']);
    expect(buildSubjectTag('')).toBeNull();
    expect(buildReplySubjectTag([['subject', 'Hello']])).toEqual(['subject', 'Hello']);
  });
});

describe('NIP-30 custom emoji', () => {
  const tags = [
    ['emoji', 'party', 'https://example.com/party.png'],
    ['emoji', 'party', 'https://example.com/duplicate.png'],
    ['emoji', 'bad name', 'https://example.com/x.png'],
    ['emoji', 'script', 'javascript:alert(1)'],
  ];

  it('parses valid tags and rejects invalid shortcodes or URLs', () => {
    const parsed = parseCustomEmojiTags(tags);
    expect(parsed.size).toBe(1);
    expect(parsed.get('party')?.url).toBe('https://example.com/party.png');
    expect(buildCustomEmojiTag('wave', 'https://example.com/wave.gif')).toEqual(['emoji', 'wave', 'https://example.com/wave.gif']);
    expect(buildCustomEmojiTag('bad name', 'https://example.com/a.png')).toBeNull();
  });

  it('splits known shortcodes and preserves unknown ones literally', () => {
    expect(splitCustomEmoji('Hi :party: at 12:30:45 :nope:', tags)).toEqual([
      { type: 'text', text: 'Hi ' },
      { type: 'emoji', name: 'party', url: 'https://example.com/party.png' },
      { type: 'text', text: ' at 12:30:45 :nope:' },
    ]);
  });
});

describe('NIP-36 content warning', () => {
  it('reads reason and labels and builds tags', () => {
    expect(isSensitiveContent([['content-warning']])).toBe(true);
    const warning = getContentWarning([
      ['content-warning', 'Spoilers'],
      ['l', 'spoiler', 'content-warning'],
    ]);
    expect(warning).toEqual({ reason: 'Spoilers', labels: ['spoiler'] });
    expect(buildContentWarningTags('Nudity', ['NS-nud'])).toEqual([
      ['content-warning', 'Nudity'],
      ['L', 'content-warning'],
      ['l', 'NS-nud', 'content-warning'],
    ]);
    expect(getContentWarning([['t', 'news']])).toBeNull();
  });
});

describe('NIP-37 draft wraps', () => {
  const sk = generateSecretKey();
  const signer = createNsecSigner(sk);
  const pubkey = getPublicKey(sk);
  const draft: UnsignedEvent = {
    kind: 1,
    pubkey,
    created_at: 1700000000,
    tags: [['t', 'bch']],
    content: 'private draft text',
  };

  it('encrypts, signs and decrypts a draft wrap with an expiration', async () => {
    const wrap = await createDraftWrap(draft, signer, { identifier: 'compose-1', createdAt: 1700000100 });
    expect(wrap.kind).toBe(DRAFT_WRAP_KIND);
    expect(wrap.content).not.toContain('private draft text');
    expect(wrap.tags).toEqual([
      ['d', 'compose-1'],
      ['k', '1'],
      ['expiration', String(1700000100 + 90 * 86400)],
    ]);
    const decoded = await decryptDraftWrap(wrap, signer);
    expect(decoded.deleted).toBe(false);
    expect(decoded.draft).toEqual(draft);
    expect(decoded.identifier).toBe('compose-1');
  });

  it('represents a deleted draft with blank content and rejects wrong keys', async () => {
    const tombstone = await createDraftWrap(draft, signer, { identifier: 'compose-1', deleted: true });
    expect(tombstone.content).toBe('');
    const decoded = await decryptDraftWrap(tombstone, signer);
    expect(decoded.deleted).toBe(true);
    expect(decoded.draft).toBeNull();
    const other = createNsecSigner(generateSecretKey());
    await expect(decryptDraftWrap(tombstone, other)).rejects.toThrow(/not authored by the active signer/);
  });

  it('creates checkpoints and private relay lists', async () => {
    const checkpoint = await createDraftWrap(draft, signer, { identifier: 'compose-1', checkpoint: true });
    expect(checkpoint.kind).toBe(DRAFT_CHECKPOINT_KIND);
    expect(checkpoint.tags[0]).toEqual(['a', `31234:${pubkey}:compose-1`]);
    const relayList = await createPrivateRelayList(
      ['wss://a.example', 'wss://a.example', 'ws://unsafe.example'],
      signer,
    );
    expect(relayList.kind).toBe(PRIVATE_RELAY_LIST_KIND);
    expect(relayList.tags).toEqual([]);
    expect(relayList.content).not.toContain('a.example');
    expect(await decryptPrivateRelayList(relayList, signer)).toEqual(['wss://a.example']);
  });
});

describe('NIP-45 event counts', () => {
  it('parses COUNT responses and rejects malformed count payloads', () => {
    expect(parseCountMessage(['COUNT', 'sub', { count: 5 }])).toEqual({ id: 'sub', count: 5 });
    expect(parseCountMessage(['COUNT', 'sub', { count: 5, approximate: true }])?.approximate).toBe(true);
    expect(parseCountMessage(['COUNT', 'sub', { count: -1 }])).toBeNull();
    expect(parseCountMessage(['COUNT', 'sub', { count: '5' }])).toBeNull();
    expect(parseCountMessage(['NOTICE', 'x'])).toBeNull();
  });

  it('computes deterministic HLL offsets for ids, addresses and arbitrary strings', () => {
    const id = '1'.repeat(64);
    expect(getHllOffset({ '#e': [id] })).toBe(1 + 8);
    const pubkey = `${'a'.repeat(32)}${'f'.repeat(32)}`;
    expect(getHllOffset({ '#p': [`30023:${pubkey}:post`] })).toBe(15 + 8);
    const hashed = getHllOffset({ '#t': ['bitcoin'] });
    expect(hashed).toBeGreaterThanOrEqual(8);
    expect(hashed).toBeLessThanOrEqual(23);
    expect(getHllOffset({ kinds: [1] })).toBeNull();
  });

  it('merges and estimates HLL registers', () => {
    const a = new Uint8Array(HLL_REGISTERS);
    const b = new Uint8Array(HLL_REGISTERS);
    a[0] = 3; a[1] = 2;
    b[0] = 1; b[2] = 4;
    const merged = mergeHll([a, b]);
    expect(Array.from(merged.slice(0, 3))).toEqual([3, 2, 4]);
    expect(estimateHll(new Uint8Array(HLL_REGISTERS))).toBe(0);
    expect(estimateHll(merged)).toBeGreaterThan(0);
    expect(parseHll('0'.repeat(512))).toHaveLength(HLL_REGISTERS);
    expect(parseHll('xyz')).toBeNull();
  });

  it('aggregates HLL responses and falls back to the max exact count', () => {
    const hll = new Uint8Array(HLL_REGISTERS);
    hll[0] = 5;
    const aggregated = aggregateCountResponses([
      { count: 100, approximate: true, hll },
      { count: 120, approximate: true, hll },
    ]);
    expect(aggregated.approximate).toBe(true);
    expect(aggregated.hll).toEqual(hll);
    const exact = aggregateCountResponses([{ count: 10 }, { count: 12, approximate: true }]);
    expect(exact).toEqual({ count: 12, approximate: true, sources: 2 });
  });

  it('adds a pubkey into HLL registers at the selected byte', () => {
    const registers = new Uint8Array(HLL_REGISTERS);
    addPubkeyToHll(registers, 'f'.repeat(64), 9);
    expect(registers[0xff]).toBeGreaterThan(0);
    expect(() => addPubkeyToHll(registers, 'f'.repeat(64), 2)).toThrow();
  });
});

describe('NIP-49 ncryptsec', () => {
  it('decrypts the official test vector with NFKC password normalization', () => {
    const ncryptsec = 'ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57lspw8gsq6yphnm8623nsl8xn9j4jdzz84zm3frztj3z7s35vpzmqf6ksu8r89qk5z2zxfmu5gv8th8wclt0h4p';
    expect(isNcryptsec(ncryptsec)).toBe(true);
    const secret = importNcryptsec(ncryptsec, 'nostr');
    expect(Buffer.from(secret).toString('hex')).toBe('3501454135014541350145413501453fefb02227e449e57cf4d3a3ce05378683');
  });

  it('round-trips an export and rejects short passwords and invalid values', () => {
    const secret = generateSecretKey();
    const encrypted = exportNcryptsec(secret, 'correct horse', 12, 1);
    expect(isNcryptsec(encrypted)).toBe(true);
    expect(importNcryptsec(encrypted, 'correct horse')).toEqual(secret);
    expect(() => importNcryptsec(encrypted, 'wrong')).toThrow();
    expect(() => exportNcryptsec(secret, '', 12)).toThrow(/password/);
    expect(() => importNcryptsec('nsec1bad', 'x')).toThrow(/Invalid ncryptsec/);
  });
});

describe('NIP-62 vanish and NIP-67/70 helpers', () => {
  it('builds global and targeted vanish requests', () => {
    const global = buildVanishTemplate({ relays: [ALL_RELAYS], reason: 'GDPR', createdAt: 100 });
    expect(global.kind).toBe(62);
    expect(isGlobalVanish(global.tags)).toBe(true);
    expect(getVanishRelays(global.tags)).toEqual([ALL_RELAYS]);
    const targeted = buildVanishTemplate({ relays: ['wss://a.example'], createdAt: 100 });
    expect(isGlobalVanish(targeted.tags)).toBe(false);
    expect(() => buildVanishTemplate({ relays: [] })).toThrow();
    expect(() => buildVanishTemplate({ relays: ['not a url'] })).toThrow();
  });

  it('parses NIP-67 EOSE hints and ignores unknown hints', () => {
    const finish = parseEoseMessage(['EOSE', 'sub', ['finish', 'future-hint']]);
    expect(finish?.hints).toEqual({ finish: true, more: false, auth: false });
    expect(isEoseComplete(finish)).toBe(true);
    expect(shouldPaginate(finish)).toBe(false);
    const more = parseEoseMessage(['EOSE', 'sub', ['more', 'auth']]);
    expect(shouldPaginate(more)).toBe(true);
    expect(isEoseComplete(more)).toBe(false);
    expect(parseEoseMessage(['EOSE', 'sub'])).toEqual({ subId: 'sub', hints: { finish: false, more: false, auth: false }, rawHints: [] });
    expect(parseEoseMessage(['EVENT', 'sub'])).toBeNull();
  });

  it('recognizes NIP-70 protected tags', () => {
    expect(buildProtectedTag()).toEqual(['-']);
    expect(isProtectedEvent([['-']])).toBe(true);
    expect(isProtectedEvent([['t', 'bch']])).toBe(false);
  });
});
