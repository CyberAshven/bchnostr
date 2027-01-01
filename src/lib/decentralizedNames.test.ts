import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  decentralizedProviderLabel,
  describeDecentralizedIdentifier,
  detectDecentralizedProvider,
  looksLikeDecentralizedIdentifier,
  resolveDecentralizedName,
} from './decentralizedNames';
import { ENS_REGISTRY, NOSTR_COIN_TYPE } from './decentralized/ens';
import { encodeMultiCoinAddrCall, encodeResolverCall, encodeTextCall, namehash } from './decentralized/evm';

const PUBKEY = '55'.repeat(32);
const RESOLVER = '0x1234567890abcdef1234567890abcdef12345678';

function pad32(value: number): string {
  return value.toString(16).padStart(64, '0');
}
function abiString(value: string): string {
  const bytes = new TextEncoder().encode(value);
  return `0x${pad32(0x20)}${pad32(bytes.length)}${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('').padEnd(Math.ceil(bytes.length / 32) * 64, '0')}`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('unified decentralized name detection', () => {
  it('routes each namespace to its provider', () => {
    const cases: Array<[string, string | null]> = [
      ['example.bit', 'namecoin'],
      ['alice@example.bit', 'namecoin'],
      ['d/example', 'namecoin'],
      ['id/alice', 'namecoin'],
      ['example.eth', 'ens'],
      ['alice@example.eth', 'ens'],
      ['example.crypto', 'unstoppable'],
      ['alice@wallet.nft', 'unstoppable'],
      ['alice/', 'handshake'],
      ['alice.exist/', 'handshake'],
      ['alice.hns', 'handshake'],
      ['alice@alice.hns', 'handshake'],
      ['hns:alice.exist', 'handshake'],
      ['bitcoin cash', null],
      ['alice@example.com', null],
      ['example.com', null],
      ['.bit', null],
      ['alice@.bit', null],
      ['npub1abc', null],
    ];
    for (const [input, provider] of cases) {
      expect(detectDecentralizedProvider(input), input).toBe(provider);
    }
    expect(looksLikeDecentralizedIdentifier('example.eth')).toBe(true);
    expect(looksLikeDecentralizedIdentifier('just words')).toBe(false);
  });

  it('describes each provider with a readable label', () => {
    expect(describeDecentralizedIdentifier('example.bit')).toBe('Namecoin domain');
    expect(describeDecentralizedIdentifier('example.eth')).toBe('ENS name');
    expect(describeDecentralizedIdentifier('example.crypto')).toBe('Unstoppable Domains name');
    expect(describeDecentralizedIdentifier('alice/')).toBe('Handshake name');
    expect(decentralizedProviderLabel('example.eth')).toBe('ENS');
    expect(decentralizedProviderLabel('example.crypto')).toBe('Unstoppable Domains');
    expect(decentralizedProviderLabel('example.bit')).toBe('Namecoin');
    expect(decentralizedProviderLabel('alice/')).toBe('Handshake');
    expect(decentralizedProviderLabel('plain words')).toBe('decentralized name');
  });

  it('returns not-a-decentralized-name for ordinary queries and aborted signals', async () => {
    await expect(resolveDecentralizedName('plain words')).resolves.toEqual({
      status: 'not-a-decentralized-name',
      identifier: 'plain words',
    });
    const controller = new AbortController();
    controller.abort();
    await expect(resolveDecentralizedName('example.eth', controller.signal)).resolves.toMatchObject({
      status: 'network-error',
      provider: 'ens',
      message: 'aborted',
    });
  });

  it('dispatches ENS resolution and caches the result', async () => {
    const node = namehash('cached.eth');
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        params: [{ to: string; data: string }, string];
      };
      const { to, data } = body.params[0];
      let result: string = '0x';
      if (to === ENS_REGISTRY && data === encodeResolverCall(node)) {
        result = `0x${RESOLVER.slice(2).padStart(64, '0')}`;
      } else if (to === RESOLVER && data === encodeTextCall(node, 'nostr')) {
        result = abiString(PUBKEY);
      } else if (to === RESOLVER && data === encodeMultiCoinAddrCall(node, NOSTR_COIN_TYPE)) {
        result = '0x';
      }
      const bytes = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    const first = await resolveDecentralizedName('cached.eth');
    expect(first).toMatchObject({
      status: 'success',
      provider: 'ens',
      providerLabel: 'ENS',
      pubkey: PUBKEY,
    });
    const calls = fetchMock.mock.calls.length;
    const second = await resolveDecentralizedName('cached.eth');
    expect(second).toEqual(first);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
  it('aborts an in-flight lookup and stops provider retries', async () => {
    let calls = 0;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const pending = resolveDecentralizedName('abort.eth', controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(pending).resolves.toMatchObject({
      status: 'network-error',
      provider: 'ens',
      message: 'aborted',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
  });
  it('starts fresh work after an aborted lookup released the inflight entry', async () => {
    let calls = 0;
    const node = namehash('retry.eth');
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          }, { once: true });
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        params: [{ to: string; data: string }, string];
      };
      const { to, data } = body.params[0];
      let result = '0x';
      if (to === ENS_REGISTRY && data === encodeResolverCall(node)) {
        result = `0x${RESOLVER.slice(2).padStart(64, '0')}`;
      } else if (to === RESOLVER && data === encodeTextCall(node, 'nostr')) {
        result = abiString(PUBKEY);
      }
      const bytes = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      } as unknown as Response);
    });
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const first = resolveDecentralizedName('retry.eth', controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(first).resolves.toMatchObject({ status: 'network-error', message: 'aborted' });
    const second = await resolveDecentralizedName('retry.eth');
    expect(second).toMatchObject({ status: 'success', pubkey: PUBKEY });
    expect(calls).toBeGreaterThan(1);
  });
});
