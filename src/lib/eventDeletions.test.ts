import { describe, expect, it } from 'vitest';
import { finalizeEvent, getPublicKey } from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import { buildDeletionEventTags, processDeletionEvents } from './eventDeletions';

const aliceSk = hexToBytes('11'.repeat(32));
const bobSk = hexToBytes('22'.repeat(32));
const alicePk = getPublicKey(aliceSk);
const bobPk = getPublicKey(bobSk);

function deletion(sk: Uint8Array, eventId: string) {
  return finalizeEvent({
    kind: 5,
    created_at: 1700000000,
    tags: [['e', eventId]],
    content: '',
  }, sk);
}

describe('processDeletionEvents', () => {
  it('accepts a kind 5 deletion authored by the target event author', () => {
    const targetId = 'a'.repeat(64);
    const pending = new Map([[targetId, alicePk]]);
    expect(processDeletionEvents([deletion(aliceSk, targetId)], pending)).toEqual([targetId]);
  });

  it('rejects a deletion signed by a different author', () => {
    const targetId = 'a'.repeat(64);
    const pending = new Map([[targetId, alicePk]]);
    expect(processDeletionEvents([deletion(bobSk, targetId)], pending)).toEqual([]);
  });

  it('rejects forged signatures and non-kind-5 events', () => {
    const targetId = 'a'.repeat(64);
    const pending = new Map([[targetId, alicePk]]);
    const forged = JSON.parse(JSON.stringify({ ...deletion(aliceSk, targetId), id: 'f'.repeat(64), sig: '0'.repeat(128) }));
    const note = finalizeEvent({
      kind: 1,
      created_at: 1700000000,
      tags: [['e', targetId]],
      content: 'not a deletion',
    }, aliceSk);
    expect(processDeletionEvents([forged as typeof note, note], pending)).toEqual([]);
  });

  it('only returns ids present in the pending map', () => {
    const pending = new Map([['a'.repeat(64), alicePk]]);
    const ev = finalizeEvent({
      kind: 5,
      created_at: 1700000000,
      tags: [['e', 'a'.repeat(64)], ['e', 'b'.repeat(64)]],
      content: '',
    }, aliceSk);
    expect(processDeletionEvents([ev], pending)).toEqual(['a'.repeat(64)]);
  });
});

describe('buildDeletionEventTags', () => {
  it('builds e + k tags for regular events', () => {
    const id = 'e'.repeat(64);
    expect(buildDeletionEventTags({
      id,
      kind: 1,
      pubkey: alicePk,
      tags: [],
    })).toEqual([['e', id], ['k', '1']]);
  });

  it('adds the a coordinate for addressable events and normalizes the pubkey', () => {
    const id = 'f'.repeat(64);
    expect(buildDeletionEventTags({
      id,
      kind: 30023,
      pubkey: alicePk.toUpperCase(),
      tags: [['d', 'my-article']],
    })).toEqual([
      ['e', id],
      ['k', '30023'],
      ['a', `30023:${alicePk}:my-article`],
    ]);
  });

  it('uses an empty d value when an addressable event has no d tag', () => {
    const id = '1'.repeat(64);
    expect(buildDeletionEventTags({
      id,
      kind: 30402,
      pubkey: alicePk,
      tags: [],
    })[2]).toEqual(['a', `30402:${alicePk}:`]);
  });
});
