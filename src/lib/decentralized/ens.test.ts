import { afterEach, describe, it, expect, vi } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { nip19 } from 'nostr-tools';
import {
  describeEnsIdentifier,
  ensNamehashForTest,
  looksLikeEnsIdentifier,
  NOSTR_COIN_TYPE,
  parseEnsIdentifier,
  parseNostrAddressBytes,
  resolveEns,
  ENS_REGISTRY,
} from './ens';
import { decodeAddressWord, decodeDynamicBytes, decodeDynamicString, encodeMultiCoinAddrCall, encodeResolverCall, encodeTextCall, namehash } from './evm';

const PUBKEY = '11'.repeat(32);
const NPUB = nip19.npubEncode(PUBKEY);
const RESOLVER = '0x1234567890abcdef1234567890abcdef12345678';

function pad32(value: string | number | bigint): string {
  return BigInt(typeof value === 'string' && value.startsWith('0x') ? value : `0x${value.toString(16)}`)
    .toString(16)
    .padStart(64, '0');
}

function abiString(value: string): string {
  const bytes = new TextEncoder().encode(value);
  return `0x${pad32(0x20)}${pad32(bytes.length)}${bytesToHex(bytes).padEnd(Math.ceil(bytes.length / 32) * 64, '0')}`;
}

function abiBytes(bytes: Uint8Array): string {
  return `0x${pad32(0x20)}${pad32(bytes.length)}${bytesToHex(bytes).padEnd(Math.ceil(bytes.length / 32) * 64, '0')}`;
}

function resolverWord(): string {
  return `0x${RESOLVER.slice(2).padStart(64, '0')}`;
}

function mockRpc(handler: (to: string, data: string) => string | null) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      method: string;
      params: [{ to: string; data: string }, string];
    };
    const result = handler(body.params[0].to, body.params[0].data);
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

describe('ENS identifier and namehash helpers', () => {
  it('matches standard EIP-137 namehash vectors', () => {
    expect(ensNamehashForTest('eth')).toBe('0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae');
    expect(ensNamehashForTest('aliez.eth')).toBe('0xce38f95dfcdafe0b97218fe3f91651d86747e14dd3645dc79466b47d5ed95d77');
    expect(namehash('')).toBe('0'.repeat(64));
    expect(() => namehash('bad..eth')).toThrow();
  });

  it('parses ENS identifiers and NIP-05 style subnames', () => {
    expect(parseEnsIdentifier('Example.ETH')).toEqual({
      name: 'example.eth',
      subname: null,
      localPart: '_',
      displayName: 'example.eth',
    });
    expect(parseEnsIdentifier('alice@example.eth')).toEqual({
      name: 'example.eth',
      subname: 'alice.example.eth',
      localPart: 'alice',
      displayName: 'alice@example.eth',
    });
    expect(parseEnsIdentifier('sub.example.eth')).toEqual({
      name: 'sub.example.eth',
      subname: null,
      localPart: '_',
      displayName: 'sub.example.eth',
    });
    expect(parseEnsIdentifier('alice@example.com')).toBeNull();
    expect(parseEnsIdentifier('example')).toBeNull();
    expect(parseEnsIdentifier('-bad.eth')).toBeNull();
    expect(looksLikeEnsIdentifier('example.eth')).toBe(true);
    expect(describeEnsIdentifier('alice@example.eth')).toBe('ENS NIP-05');
    expect(describeEnsIdentifier('example.eth')).toBe('ENS name');
  });

  it('encodes calls and decodes ABI values', () => {
    const node = namehash('example.eth');
    expect(encodeResolverCall(node)).toMatch(/^0x0178b8bf[0-9a-f]{64}$/);
    expect(encodeTextCall(node, 'nostr')).toMatch(/^0x59d1d43c/);
    expect(encodeMultiCoinAddrCall(node, NOSTR_COIN_TYPE)).toMatch(/^0xf1cb7e06/);
    expect(decodeAddressWord('0x' + pad32(0) )).toBeNull();
    expect(decodeAddressWord('0x' + RESOLVER.slice(2).padStart(64, '0'))).toBe(RESOLVER);
    expect(decodeDynamicString(abiString('npub1example'))).toBe('npub1example');
    expect(decodeDynamicBytes(abiBytes(hexToBytes(PUBKEY)))).toEqual(hexToBytes(PUBKEY));
    expect(decodeDynamicString('0x')).toBeNull();
    expect(decodeDynamicString('0x1234')).toBeNull();
  });

  it('parses Nostr addresses returned by addr coinType 1237', () => {
    expect(parseNostrAddressBytes(hexToBytes(PUBKEY))).toBe(PUBKEY);
    expect(parseNostrAddressBytes(new TextEncoder().encode(NPUB))).toBe(PUBKEY);
    expect(parseNostrAddressBytes(new TextEncoder().encode('bogus'))).toBeNull();
  });
});

describe('ENS resolver over JSON-RPC', () => {
  it('resolves the nostr text record to an npub', async () => {
    const node = namehash('example.eth');
    vi.stubGlobal('fetch', mockRpc((to, data) => {
      if (to === ENS_REGISTRY && data === encodeResolverCall(node)) return resolverWord();
      if (to === RESOLVER && data === encodeTextCall(node, 'nostr')) return abiString(NPUB);
      return null;
    }));
    const out = await resolveEns('example.eth');
    expect(out).toMatchObject({
      status: 'success',
      provider: 'ens',
      providerLabel: 'ENS',
      pubkey: PUBKEY,
      relays: [],
      name: 'example.eth',
      localPart: '_',
    });
  });

  it('falls back to ENSIP-9 addr coinType 1237', async () => {
    const node = namehash('example.eth');
    vi.stubGlobal('fetch', mockRpc((to, data) => {
      if (to === ENS_REGISTRY && data === encodeResolverCall(node)) return resolverWord();
      if (to === RESOLVER && data === encodeTextCall(node, 'nostr')) return abiString('');
      if (to === RESOLVER && data === encodeTextCall(node, 'social.nostr.pubkey')) return abiString('');
      if (to === RESOLVER && data === encodeMultiCoinAddrCall(node, NOSTR_COIN_TYPE)) {
        return abiBytes(hexToBytes(PUBKEY));
      }
      return null;
    }));
    const out = await resolveEns('example.eth');
    expect(out).toMatchObject({ status: 'success', provider: 'ens', pubkey: PUBKEY });
  });

  it('resolves named entries through a subname text record or addr record', async () => {
    const subNode = namehash('alice.example.eth');
    vi.stubGlobal('fetch', mockRpc((to, data) => {
      if (to === ENS_REGISTRY && data === encodeResolverCall(subNode)) return resolverWord();
      if (to === RESOLVER && data === encodeTextCall(subNode, 'nostr')) return abiString(NPUB);
      return null;
    }));
    const out = await resolveEns('alice@example.eth');
    expect(out).toMatchObject({
      status: 'success',
      pubkey: PUBKEY,
      relays: [],
      name: 'alice@example.eth',
      localPart: 'alice',
    });

    vi.stubGlobal('fetch', mockRpc((to, data) => {
      if (to === ENS_REGISTRY && data === encodeResolverCall(subNode)) return resolverWord();
      if (to === RESOLVER && data === encodeTextCall(subNode, 'nostr')) return abiString('');
      if (to === RESOLVER && data === encodeTextCall(subNode, 'social.nostr.pubkey')) return abiString('');
      if (to === RESOLVER && data === encodeMultiCoinAddrCall(subNode, NOSTR_COIN_TYPE)) {
        return abiBytes(hexToBytes(PUBKEY));
      }
      return null;
    }));
    await expect(resolveEns('alice@example.eth')).resolves.toMatchObject({
      status: 'success',
      pubkey: PUBKEY,
      name: 'alice@example.eth',
    });
  });

  it('falls back to a root names map when the subname has no resolver', async () => {
    const subNode = namehash('alice.example.eth');
    const rootNode = namehash('example.eth');
    vi.stubGlobal('fetch', mockRpc((to, data) => {
      if (to === ENS_REGISTRY && data === encodeResolverCall(subNode)) return null;
      if (to === ENS_REGISTRY && data === encodeResolverCall(rootNode)) return resolverWord();
      if (to === RESOLVER && data === encodeTextCall(rootNode, 'nostr')) {
        return abiString(JSON.stringify({ names: { alice: PUBKEY }, relays: { [PUBKEY]: ['wss://relay.example'] } }));
      }
      return null;
    }));
    const out = await resolveEns('alice@example.eth');
    expect(out).toMatchObject({
      status: 'success',
      pubkey: PUBKEY,
      relays: ['wss://relay.example'],
      name: 'alice@example.eth',
    });
  });

  it('treats a valid root single identity as no-nostr-field for a named local part', async () => {
    const subNode = namehash('alice.example.eth');
    const rootNode = namehash('example.eth');
    vi.stubGlobal('fetch', mockRpc((to, data) => {
      if (to === ENS_REGISTRY && data === encodeResolverCall(subNode)) return null;
      if (to === ENS_REGISTRY && data === encodeResolverCall(rootNode)) return resolverWord();
      if (to === RESOLVER && data === encodeTextCall(rootNode, 'nostr')) return abiString(NPUB);
      return null;
    }));
    await expect(resolveEns('alice@example.eth')).resolves.toMatchObject({
      status: 'no-nostr-field',
      name: 'alice@example.eth',
    });
  });

  it('treats a reverting resolver call as a missing record, not an RPC outage', async () => {
    const node = namehash('revert.eth');
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        method: string;
        params: [{ to: string; data: string }, string];
      };
      const payload = body.params[0].to === ENS_REGISTRY && body.params[0].data === encodeResolverCall(node)
        ? { jsonrpc: '2.0', id: 1, result: resolverWord() }
        : { jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted' } };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      } as unknown as Response;
    }));
    await expect(resolveEns('revert.eth')).resolves.toMatchObject({
      status: 'no-nostr-field',
      provider: 'ens',
    });
  });

  it('rejects invalid local parts and oversized labels before RPC', () => {
    expect(parseEnsIdentifier('a..b@example.eth')).toBeNull();
    expect(parseEnsIdentifier('.@example.eth')).toBeNull();
    expect(parseEnsIdentifier(`${'a'.repeat(64)}@example.eth`)).toBeNull();
    expect(parseEnsIdentifier(`${'a'.repeat(64)}.eth`)).toBeNull();
  });

  it('reports not found, missing field and malformed records', async () => {
    vi.stubGlobal('fetch', mockRpc(() => null));
    await expect(resolveEns('missing.eth')).resolves.toMatchObject({
      status: 'name-not-found',
      provider: 'ens',
      name: 'missing.eth',
    });

    const node = namehash('empty.eth');
    vi.stubGlobal('fetch', mockRpc((to, data) => {
      if (to === ENS_REGISTRY && data === encodeResolverCall(node)) return resolverWord();
      return null;
    }));
    await expect(resolveEns('empty.eth')).resolves.toMatchObject({ status: 'no-nostr-field' });

    vi.stubGlobal('fetch', mockRpc((to, data) => {
      if (to === ENS_REGISTRY && data === encodeResolverCall(node)) return resolverWord();
      if (to === RESOLVER && data === encodeTextCall(node, 'nostr')) return abiString('not a key');
      return null;
    }));
    await expect(resolveEns('empty.eth')).resolves.toMatchObject({ status: 'malformed-record' });
  });

  it('reports unreachable RPC endpoints and leaves non-ENS names alone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const out = await resolveEns('example.eth');
    expect(out).toMatchObject({ status: 'servers-unreachable', provider: 'ens' });
    await expect(resolveEns('example.bit')).resolves.toMatchObject({
      status: 'not-a-decentralized-name',
    });
  });
});
