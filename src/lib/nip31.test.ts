import { describe, expect, it } from 'vitest';
import { getEventAlt, isUnknownEventKind, unknownEventAlt } from './nip31';

describe('NIP-31 unknown event fallback', () => {
  it('extracts and bounds alt tags', () => {
    expect(getEventAlt([['alt', '  Custom event summary  ']])).toBe('Custom event summary');
    expect(getEventAlt([['alt', 'x'.repeat(600)]])).toHaveLength(500);
    expect(getEventAlt([['alt', '\n\t']])).toBeNull();
    expect(getEventAlt(null)).toBeNull();
  });

  it('uses alt only for unknown kinds', () => {
    expect(isUnknownEventKind(1)).toBe(false);
    expect(isUnknownEventKind(2003)).toBe(false);
    expect(isUnknownEventKind(37516)).toBe(false);
    expect(isUnknownEventKind(39999)).toBe(true);
    expect(unknownEventAlt({ kind: 39999, tags: [['alt', 'Magic widget']] })).toBe('Magic widget');
    expect(unknownEventAlt({ kind: 1, tags: [['alt', 'Normal note']] })).toBeNull();
  });
});
