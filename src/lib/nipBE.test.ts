import { describe, expect, it } from 'vitest';
import {
  NIP_BE_CLIENT_ROLE_UUID,
  NIP_BE_RELAY_ROLE_UUID,
  NipBleChannel,
  NipBleChunkAssembler,
  buildNipBleNegOpen,
  chooseNipBleRole,
  decodeNipBleChunks,
  decodeNipBleParts,
  encodeNipBleMessage,
  type NipBleLink,
} from './nipBE';

describe('NIP-BE BLE communications protocol', () => {
  it('assigns roles by highest device UUID and fixed role UUIDs', () => {
    expect(chooseNipBleRole(NIP_BE_RELAY_ROLE_UUID, '00000000-0000-0000-0000-000000000001')).toBe('relay');
    expect(chooseNipBleRole(NIP_BE_CLIENT_ROLE_UUID, 'ffffffff-ffff-ffff-ffff-ffffffffffff')).toBe('client');
    expect(chooseNipBleRole('0000000000000000000000000000000a', '0000000000000000000000000000000b')).toBe('client');
    expect(chooseNipBleRole('ffffffff-ffff-ffff-ffff-ffffffffffff', '00000000-0000-0000-0000-000000000000')).toBe('relay');
    expect(() => chooseNipBleRole('bad', NIP_BE_CLIENT_ROLE_UUID)).toThrow(/UUID/);
  });

  it('compresses, chunks and reassembles NIP-01 messages', async () => {
    const message = ['EVENT', 'sub1', { id: 'a'.repeat(64), content: 'hello BLE '.repeat(100) }];
    const chunks = await encodeNipBleMessage(message, 64);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0][0]).toBe(0);
    expect(chunks[0][chunks[0].length - 1]).toBe(chunks.length);
    const decoded = await decodeNipBleChunks([...chunks].reverse());
    expect(decoded.message).toEqual(message);
    expect(await decodeNipBleChunks([...chunks].reverse()).then((r) => r.text)).toContain('hello BLE');
    await expect(encodeNipBleMessage('x'.repeat(70_000))).rejects.toThrow(/64 KiB/);
    await expect(decodeNipBleChunks([chunks[0]])).rejects.toThrow();
  });

  it('reassembles out-of-order chunks incrementally and rejects mismatch', async () => {
    const chunks = await encodeNipBleMessage(['OK', 'id', true, ''], 20);
    const assembler = new NipBleChunkAssembler();
    const shuffled = chunks.length > 1 ? [chunks[1], chunks[0]] : chunks;
    expect(assembler.addChunk(shuffled[0])).toBeNull();
    if (shuffled.length > 1) {
      const parts = assembler.addChunk(shuffled[1]);
      expect(parts).not.toBeNull();
      expect(await decodeNipBleParts(parts!)).toEqual({ message: ['OK', 'id', true, ''], text: '["OK","id",true,""]' });
    }
    const badAsm = new NipBleChunkAssembler();
    const bad = new Uint8Array([9, 1, 2, 9]);
    expect(() => badAsm.addChunk(bad)).toThrow(/index|cunt|count/i);
  });

  it('sends and receives through a serialized BLE link channel', async () => {
    const written: Uint8Array[] = [];
    let deliver: ((data: Uint8Array) => void) | null = null;
    const link: NipBleLink = {
      async write(bytes) { written.push(bytes); },
      onData(handler) { deliver = handler; },
      async close() { /* closed */ },
    };
    const client = new NipBleChannel(link, 32);
    const received: unknown[] = [];
    client.setHandlers({ onMessage: (message) => received.push(message) });
    await client.send(['REQ', 'sub', { kinds: [1], limit: 2 }]);
    expect(written.length).toBeGreaterThan(0);
    const inbound = await encodeNipBleMessage(['EVENT', 'sub', { id: 'b'.repeat(64) }], 16);
    for (const part of inbound.reverse()) deliver!(part);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toEqual([['EVENT', 'sub', { id: 'b'.repeat(64) }]]);
    await client.close();
  });

  it('builds the NIP-77 sync opening message', () => {
    expect(buildNipBleNegOpen('sync', { kinds: [1] }, 'negmsg')).toEqual(['NEG-OPEN', 'sync', { kinds: [1] }, 'negmsg']);
    expect(() => buildNipBleNegOpen('', {}, 'x')).toThrow();
  });
});
