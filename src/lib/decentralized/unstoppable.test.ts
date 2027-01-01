import { afterEach, describe, it, expect, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils.js';
import { nip19 } from 'nostr-tools';
import {
  decodeBoolWord,
  describeUnstoppableIdentifier,
  encodeUnsExistsCall,
  encodeUnsGetCall,
  looksLikeUnstoppableIdentifier,
  parseUnstoppableIdentifier,
  resolveUnstoppable,
  UNS_NOSTR_KEYS,
  UNS_PROXY_READER_POLYGON,
} from './unstoppable';
import { encodeStringArg, encodeUint256, functionSelector, namehash } from './evm';

const PUBKEY = '22'.repeat(32);
const NPUB = nip19.npubEncode(PUBKEY);

function pad32(value: number | string): string {
  return BigInt(typeof value === 'string' ? value : value).toString(16).padStart(64, '0');
}

function abiString(value: string): string {
  const bytes = new TextEncoder().encode(value);
  return `0x${pad32(0x20)}${pad32(bytes.length)}${bytesToHex(bytes).padEnd(Math.ceil(bytes.length / 32) * 64, '0')}`;
}

function boolWord(value: boolean): string {
  return `0x${value ? '1' : '0'}`.replace(/^0x(.)$/, (_, d) => `0x${String(d).padStart(64, '0')}`);
}

function mockRpc(handler: (data: string) => string | null) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      method: string;
      params: [{ to: string; data: string }, string];
    };
    expect(body.method).toBe('eth_call');
    expect(body.params[0].to).toBe(UNS_PROXY_READER_POLYGON);
    const result = handler(body.params[0].data);
    const bytes = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, result: result ?? '0x' }));
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    } as unknown as Response;
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Unstoppable Domains identifier and call helpers', () => {
  it('parses supported TLDs and rejects others', () => {
    expect(parseUnstoppableIdentifier('Example.CRYPTO')).toEqual({
      name: 'example.crypto',
      subname: null,
      localPart: '_',
      displayName: 'example.crypto',
    });
    expect(parseUnstoppableIdentifier('alice@example.crypto')).toEqual({
      name: 'example.crypto',
      subname: 'alice.example.crypto',
      localPart: 'alice',
      displayName: 'alice@example.crypto',
    });
    for (const tld of ['nft', 'x', 'wallet', 'blockchain', 'bitcoin', 'dao', '888']) {
      expect(looksLikeUnstoppableIdentifier(`name.${tld}`), tld).toBe(true);
    }
    expect(parseUnstoppableIdentifier('example.eth')).toBeNull();
    expect(parseUnstoppableIdentifier('example.com')).toBeNull();
    expect(parseUnstoppableIdentifier('a..b@example.crypto')).toBeNull();
    expect(parseUnstoppableIdentifier('.@example.crypto')).toBeNull();
    expect(parseUnstoppableIdentifier(`${'a'.repeat(64)}@example.crypto`)).toBeNull();
    expect(describeUnstoppableIdentifier('example.crypto')).toBe('Unstoppable Domains name');
    expect(describeUnstoppableIdentifier('alice@example.crypto')).toBe('Unstoppable Domains NIP-05');
  });

  it('encodes exists and get calls with the expected selectors', () => {
    expect(functionSelector('exists(uint256)')).toBe('4f558e79');
    expect(functionSelector('get(string,uint256)')).toBe('1be5e7ed');
    expect(encodeUnsExistsCall('example.crypto')).toBe(`0x4f558e79${namehash('example.crypto')}`);
    const key = 'nostr';
    const expected = `0x1be5e7ed${encodeUint256(0x40)}${namehash('example.crypto')}${encodeStringArg(key)}`;
    expect(encodeUnsGetCall('example.crypto', key)).toBe(expected);
    expect(decodeBoolWord(boolWord(true))).toBe(true);
    expect(decodeBoolWord(boolWord(false))).toBe(false);
    expect(decodeBoolWord('0x')).toBeNull();
    expect(UNS_NOSTR_KEYS).toContain('nostr');
  });
});

describe('Unstoppable Domains resolver over Polygon RPC', () => {
  it('resolves the nostr record to an npub', async () => {
    const exists = encodeUnsExistsCall('example.crypto');
    const get = encodeUnsGetCall('example.crypto', 'nostr');
    vi.stubGlobal('fetch', mockRpc((data) => {
      if (data === exists) return boolWord(true);
      if (data === get) return abiString(NPUB);
      return abiString('');
    }));
    const out = await resolveUnstoppable('example.crypto');
    expect(out).toMatchObject({
      status: 'success',
      provider: 'unstoppable',
      providerLabel: 'Unstoppable Domains',
      pubkey: PUBKEY,
      relays: [],
      name: 'example.crypto',
    });
  });

  it('uses the social.nostr.pubkey fallback key and relays JSON', async () => {
    const exists = encodeUnsExistsCall('example.nft');
    const get = encodeUnsGetCall('example.nft', 'social.nostr.pubkey');
    vi.stubGlobal('fetch', mockRpc((data) => {
      if (data === exists) return boolWord(true);
      if (data === get) return abiString(JSON.stringify({ pubkey: PUBKEY, relays: ['wss://relay.example'] }));
      return abiString('');
    }));
    const out = await resolveUnstoppable('example.nft');
    expect(out).toMatchObject({ status: 'success', pubkey: PUBKEY, relays: ['wss://relay.example'] });
  });

  it('tries a named subname before a root names map', async () => {
    const subExists = encodeUnsExistsCall('alice.example.crypto');
    const rootExists = encodeUnsExistsCall('example.crypto');
    const rootGet = encodeUnsGetCall('example.crypto', 'nostr');
    vi.stubGlobal('fetch', mockRpc((data) => {
      if (data === subExists) return boolWord(false);
      if (data === rootExists) return boolWord(true);
      if (data === rootGet) return abiString(JSON.stringify({ names: { alice: PUBKEY } }));
      return abiString('');
    }));
    const out = await resolveUnstoppable('alice@example.crypto');
    expect(out).toMatchObject({ status: 'success', pubkey: PUBKEY, name: 'alice@example.crypto' });
  });

  it('treats a valid root record as no-nostr-field for a named local part and skips reverts', async () => {
    const subExists = encodeUnsExistsCall('alice.example.crypto');
    const rootExists = encodeUnsExistsCall('example.crypto');
    const rootGet = encodeUnsGetCall('example.crypto', 'nostr');
    vi.stubGlobal('fetch', mockRpc((data) => {
      if (data === subExists) return boolWord(false);
      if (data === rootExists) return boolWord(true);
      if (data === rootGet) return abiString(NPUB);
      return abiString('');
    }));
    await expect(resolveUnstoppable('alice@example.crypto')).resolves.toMatchObject({
      status: 'no-nostr-field',
      name: 'alice@example.crypto',
    });

    const node = 'revert.crypto';
    const exists = encodeUnsExistsCall(node);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { params: [{ data: string }, string] };
      const payload = body.params[0].data === exists
        ? { jsonrpc: '2.0', id: 1, result: boolWord(true) }
        : { jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted' } };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      } as unknown as Response;
    }));
    await expect(resolveUnstoppable(node)).resolves.toMatchObject({ status: 'no-nostr-field' });
  });

  it('reports not found, no field, malformed values and unreachable RPC', async () => {
    vi.stubGlobal('fetch', mockRpc(() => null));
    await expect(resolveUnstoppable('none.crypto')).resolves.toMatchObject({
      status: 'name-not-found',
      provider: 'unstoppable',
    });

    const exists = encodeUnsExistsCall('empty.crypto');
    vi.stubGlobal('fetch', mockRpc((data) => (data === exists ? boolWord(true) : abiString(''))));
    await expect(resolveUnstoppable('empty.crypto')).resolves.toMatchObject({ status: 'no-nostr-field' });

    const get = encodeUnsGetCall('empty.crypto', 'nostr');
    vi.stubGlobal('fetch', mockRpc((data) => {
      if (data === exists) return boolWord(true);
      if (data === get) return abiString('not-a-key');
      return abiString('');
    }));
    await expect(resolveUnstoppable('empty.crypto')).resolves.toMatchObject({ status: 'malformed-record' });

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await expect(resolveUnstoppable('example.crypto')).resolves.toMatchObject({
      status: 'servers-unreachable',
      provider: 'unstoppable',
    });
    await expect(resolveUnstoppable('example.eth')).resolves.toMatchObject({
      status: 'not-a-decentralized-name',
    });
  });
});
