import { describe, expect, it } from 'vitest';
import { finalizeEvent, getPublicKey, type Event, type UnsignedEvent } from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import {
  NOTE_EDIT_KIND,
  appendEditDeletionTags,
  buildNoteEditTemplate,
  getEditTargetId,
  getNoteEditEventIds,
  getNoteEditHistory,
  getNoteEditInfo,
  markNoteEdit,
  noteEditInfoFromEvent,
  processEditEvents,
  type PendingEditCheck,
} from './noteEdits';

const aliceSk = hexToBytes('11'.repeat(32));
const bobSk = hexToBytes('22'.repeat(32));
const alicePk = getPublicKey(aliceSk);
const targetId = 'a'.repeat(64);

function editEvent(
  sk: Uint8Array,
  target: string,
  content: string,
  createdAt: number,
  kind = NOTE_EDIT_KIND,
): Event {
  return finalizeEvent({
    kind,
    created_at: createdAt,
    tags: [['e', target]],
    content,
  }, sk);
}

describe('noteEdits', () => {
  it('builds kind 1010 edit templates for kind 1 notes only', () => {
    const template = buildNoteEditTemplate({ id: targetId, kind: 1 }, '  fixed typo  ', 1234);
    expect(template).toEqual({
      kind: NOTE_EDIT_KIND,
      content: 'fixed typo',
      tags: [['e', targetId]],
      created_at: 1234,
    });
    expect(() => buildNoteEditTemplate({ id: targetId, kind: 1111 }, 'x')).toThrow(/kind 1/);
    expect(() => buildNoteEditTemplate({ id: targetId, kind: 1 }, '   ')).toThrow(/empty/);
    expect(() => buildNoteEditTemplate({ id: 'bad', kind: 1 }, 'x')).toThrow(/invalid/);
  });

  it('reads kind 1010 targets and legacy -edit-of targets', () => {
    const edit = editEvent(aliceSk, targetId.toUpperCase(), 'new', 10);
    expect(getEditTargetId(edit)).toBe(targetId);
    const legacy = finalizeEvent({
      kind: 1,
      created_at: 10,
      tags: [['-edit-of', targetId]],
      content: 'new',
    }, aliceSk);
    expect(getEditTargetId(legacy)).toBe(targetId);
    expect(getEditTargetId({ kind: 1010, tags: [['e', 'bad']] })).toBeNull();
    expect(getEditTargetId({ kind: 1, tags: [['t', 'x']] })).toBeNull();
    expect(noteEditInfoFromEvent(edit)).toEqual({
      eventId: edit.id,
      targetId,
      authorPubkey: alicePk,
      content: 'new',
      createdAt: 10,
      source: 'nip41',
    });
    expect(noteEditInfoFromEvent(legacy)?.source).toBe('legacy');
  });

  it('selects the newest valid same-author kind 1010 edit per pending target', () => {
    const pending = new Map<string, PendingEditCheck>([
      [targetId, { authorPubkey: alicePk, kind: 1 }],
    ]);
    const older = editEvent(aliceSk, targetId, 'older', 10);
    const newer = editEvent(aliceSk, targetId, 'newer', 20);
    const forgedAuthor = editEvent(bobSk, targetId, 'forged author', 30);
    const forgedSig = JSON.parse(JSON.stringify(newer)) as Event;
    forgedSig.id = 'c'.repeat(64);
    forgedSig.sig = '0'.repeat(128);
    const otherKind = editEvent(aliceSk, targetId, 'other kind', 40, 1);
    const unknownTarget = editEvent(aliceSk, 'b'.repeat(64), 'unknown', 50);

    const best = processEditEvents(
      [older, newer, forgedAuthor, forgedSig, otherKind, unknownTarget],
      pending,
    );
    expect(best.get(targetId)?.id).toBe(newer.id);
    expect(best.has('b'.repeat(64))).toBe(false);
  });

  it('rejects kind 1010 edits for non-kind-1 pending targets', () => {
    const pending = new Map<string, PendingEditCheck>([
      [targetId, { authorPubkey: alicePk, kind: 42 }],
    ]);
    const edit = editEvent(aliceSk, targetId, 'not allowed', 10);
    expect(processEditEvents([edit], pending).size).toBe(0);
  });

  it('tie-breaks edits by created_at then event id', () => {
    const a = editEvent(aliceSk, targetId, 'a', 10);
    const b = editEvent(aliceSk, targetId, 'b', 10);
    const expected = a.id > b.id ? a : b;
    const pending = new Map<string, PendingEditCheck>([
      [targetId, { authorPubkey: alicePk, kind: 1 }],
    ]);
    expect(processEditEvents([a, b], pending).get(targetId)?.id).toBe(expected.id);
    expect(processEditEvents([b, a], pending).get(targetId)?.id).toBe(expected.id);
  });

  it('caches locally marked edits and ignores older ones', () => {
    const id = 'd'.repeat(64);
    const older = editEvent(aliceSk, id, 'first', 10);
    const newer = editEvent(aliceSk, id, 'second', 20);
    markNoteEdit(id, older);
    expect(getNoteEditInfo(id)?.content).toBe('first');
    markNoteEdit(id, newer);
    expect(getNoteEditInfo(id)).toMatchObject({ content: 'second', source: 'nip41' });
    markNoteEdit(id, older);
    expect(getNoteEditInfo(id)?.content).toBe('second');
    expect(getNoteEditInfo(undefined)).toBeNull();
    // A legacy -edit-of event cannot overwrite a kind 1010 cache entry.
    const legacy = finalizeEvent({
      kind: 1,
      created_at: 30,
      tags: [['-edit-of', id]],
      content: 'legacy',
    }, aliceSk);
    markNoteEdit(id, legacy);
    expect(getNoteEditInfo(id)?.content).toBe('second');
  });

  it('keeps edit history and appends all edit ids to NIP-09 deletion tags', () => {
    const id = 'e'.repeat(64);
    const first = editEvent(aliceSk, id, 'v1', 10);
    const second = editEvent(aliceSk, id, 'v2', 20);
    markNoteEdit(id, first);
    markNoteEdit(id, second);
    expect(getNoteEditInfo(id)?.content).toBe('v2');
    expect(getNoteEditHistory(id).map((edit) => edit.content)).toEqual(['v1', 'v2']);
    expect(getNoteEditEventIds(id).sort()).toEqual([first.id, second.id].sort());

    const tags: string[][] = [['e', id], ['k', '1']];
    appendEditDeletionTags(tags, id);
    expect(tags).toEqual(expect.arrayContaining([
      ['e', first.id],
      ['e', second.id],
      ['k', '1010'],
    ]));
    // Appending twice must not duplicate tags.
    const again: string[][] = [['e', id], ['k', '1']];
    appendEditDeletionTags(again, id);
    appendEditDeletionTags(again, id);
    expect(again.filter((tag) => tag[0] === 'e' && tag[1] === first.id)).toHaveLength(1);
    expect(again.filter((tag) => tag[0] === 'k' && tag[1] === '1010')).toHaveLength(1);
  });

  it('rejects an unsigned/malformed kind 1010 event', () => {
    const unsigned: UnsignedEvent = {
      kind: NOTE_EDIT_KIND,
      pubkey: alicePk,
      created_at: 10,
      tags: [['e', targetId]],
      content: 'x',
    };
    const pending = new Map<string, PendingEditCheck>([
      [targetId, { authorPubkey: alicePk, kind: 1 }],
    ]);
    expect(processEditEvents([unsigned as unknown as Event], pending).size).toBe(0);
  });
});
