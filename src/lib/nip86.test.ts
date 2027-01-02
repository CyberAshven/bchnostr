import { describe, expect, it, vi } from 'vitest';
import { finalizeEvent, getEventHash, verifyEvent, type Event, type UnsignedEvent } from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import {
  buildNip86Body,
  createNip86AuthHeader,
  nip86HttpUrl,
  nip86Rpc,
  parseNip86Methods,
  parseNip86PubkeyEntries,
  parseNip86Kinds,
  sha256Hex,
} from './nip86';

const secret = hexToBytes('11'.repeat(32));
const signer = {
  async getPublicKey(): Promise<string> {
    return finalizeEvent({ kind: 0, created_at: 1, tags: [], content: '' }, secret).pubkey;
  },
  async signEvent(event: UnsignedEvent & { id?: string }): Promise<Event> {
    return finalizeEvent(event as UnsignedEvent, secret);
  },
};

describe('NIP-86 relay management API client', () => {
  it('converts relay URLs and builds JSON-RPC bodies', () => {
    expect(nip86HttpUrl('wss://relay.example.com/path')).toBe('https://relay.example.com/path');
    expect(() => nip86HttpUrl('https://relay.example.com')).toThrow();
    expect(() => nip86HttpUrl('wss://localhost:8080')).toThrow(/blocked/i);
    expect(buildNip86Body('banpubkey', ['a'.repeat(64), 'spam'])).toBe(JSON.stringify({
      method: 'banpubkey',
      params: ['a'.repeat(64), 'spam'],
    }));
    expect(() => buildNip86Body('bad method', [])).toThrow(/method/i);
  });

  it('signs NIP-98 auth with u, method and payload hash', async () => {
    const body = buildNip86Body('supportedmethods', []);
    const header = await createNip86AuthHeader('wss://relay.example.com', body, signer);
    expect(header.startsWith('Nostr ')).toBe(true);
    const event = JSON.parse(atob(header.slice(6))) as Event;
    expect(event.kind).toBe(27235);
    expect(verifyEvent(event)).toBe(true);
    expect(event.id).toBe(getEventHash(event));
    expect(event.tags).toContainEqual(['u', 'https://relay.example.com/']);
    expect(event.tags).toContainEqual(['method', 'POST']);
    expect(event.tags).toContainEqual(['payload', await sha256Hex(body)]);
  });

  it('posts JSON-RPC with auth headers and surfaces relay errors', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(JSON.stringify({ result: ['supportedmethods', 'banpubkey'] }), { status: 200 });
    }) as unknown as typeof fetch;
    const result = await nip86Rpc('wss://relay.example.com', 'supportedmethods', [], signer, fakeFetch);
    expect(result).toEqual(['supportedmethods', 'banpubkey']);
    expect(capturedUrl).toBe('https://relay.example.com/');
    expect(capturedInit?.method).toBe('POST');
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/nostr+json+rpc');
    expect(headers.Authorization.startsWith('Nostr ')).toBe(true);
    expect(capturedInit?.body).toBe('{"method":"supportedmethods","params":[]}');

    const errorFetch = vi.fn(async () => new Response(JSON.stringify({ error: 'no permission' }), { status: 200 })) as unknown as typeof fetch;
    await expect(nip86Rpc('wss://relay.example.com', 'listbannedpubkeys', [], signer, errorFetch)).rejects.toThrow('no permission');
    const unauthorizedFetch = vi.fn(async () => new Response('nope', { status: 401 })) as unknown as typeof fetch;
    await expect(nip86Rpc('wss://relay.example.com', 'listbannedpubkeys', [], signer, unauthorizedFetch)).rejects.toThrow(/401/);
  });

  it('parses typed lists', () => {
    expect(parseNip86Methods(['supportedmethods', 3, 'banpubkey'])).toEqual(['supportedmethods', 'banpubkey']);
    expect(parseNip86PubkeyEntries([{ pubkey: 'A'.repeat(64), reason: 'x' }, { pubkey: 'bad' }])).toEqual([{ pubkey: 'a'.repeat(64), reason: 'x' }]);
    expect(parseNip86Kinds([1, '2', 3, -1])).toEqual([1, 3]);
  });
});
