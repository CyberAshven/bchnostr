import { afterEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import { answerRelayAuth, buildNip42Template, maybeAnswerRelayAuth } from './relayAuth';

afterEach(() => {
  delete (window as unknown as { nostr?: unknown }).nostr;
});

describe('NIP-42 relay auth', () => {
  it('builds a kind 22242 event with relay and challenge tags', () => {
    const t = buildNip42Template('wss://relay.example', 'abc', 123);
    expect(t).toEqual({
      kind: 22242,
      created_at: 123,
      tags: [['relay', 'wss://relay.example'], ['challenge', 'abc']],
      content: '',
    });
  });

  it('signs and sends AUTH once per challenge', async () => {
    const secret = generateSecretKey();
    const signer = {
      getPublicKey: async () => finalizeEvent({ kind: 0, created_at: 0, tags: [], content: '' }, secret).pubkey,
      signEvent: async (event: { kind: number; created_at: number; tags: string[][]; content: string }) =>
        finalizeEvent({ kind: event.kind, created_at: event.created_at, tags: event.tags, content: event.content }, secret),
    };
    const sent: string[] = [];
    const ws = {
      readyState: 1,
      send: (data: string): void => { sent.push(data); },
    };
    const first = await answerRelayAuth(ws, 'wss://relay.example', 'challenge-1', signer);
    expect(first).toBe(true);
    expect(sent).toHaveLength(1);
    const parsed = JSON.parse(sent[0]) as unknown[];
    expect(parsed[0]).toBe('AUTH');
    const event = parsed[1] as { kind: number; pubkey: string; tags: string[][] };
    expect(event.kind).toBe(22242);
    expect(event.pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(event.tags).toEqual([
      ['relay', 'wss://relay.example'],
      ['challenge', 'challenge-1'],
    ]);
    const second = await answerRelayAuth(ws, 'wss://relay.example', 'challenge-1', signer);
    expect(second).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('handles incoming AUTH messages through the parser', async () => {
    (window as unknown as { nostr: unknown }).nostr = {
      getPublicKey: async () => 'b'.repeat(64),
      signEvent: async (unsigned: Record<string, unknown>) => ({
        ...unsigned,
        id: 'id',
        sig: 'sig',
      }),
    };
    const sent: string[] = [];
    const ws = { readyState: 1, send: (data: string): void => { sent.push(data); } };
    expect(maybeAnswerRelayAuth(ws, 'wss://relay.example', ['AUTH', 'challenge-2'])).toBe(true);
    expect(maybeAnswerRelayAuth(ws, 'wss://relay.example', ['NOTICE', 'hello'])).toBe(false);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(JSON.parse(sent[0])[0]).toBe('AUTH');
  });
});
