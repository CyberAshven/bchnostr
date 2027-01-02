import { describe, expect, it } from 'vitest';
import {
  STATUS_KIND,
  buildClearStatusTemplate,
  buildUserStatusTemplate,
  isStatusActive,
  isStatusCleared,
  isStatusExpired,
  latestStatusesByType,
  parseUserStatus,
  resolveDisplayStatus,
  safeStatusUrl,
} from './nip38';

const pubkey = 'a'.repeat(64);

describe('NIP-38 user statuses', () => {
  it('builds general, music and other statuses with url, expiry and emoji tags', () => {
    const general = buildUserStatusTemplate({
      type: 'general',
      content: '  Sign up for nostrasia!  ',
      url: 'https://nostr.world',
      expiration: 1_700_000_000,
      emojiTags: [['emoji', 'bch', 'https://example.com/bch.png']],
      createdAt: 1_600_000_000,
    });
    expect(general.kind).toBe(STATUS_KIND);
    expect(general.content).toBe('Sign up for nostrasia!');
    expect(general.created_at).toBe(1_600_000_000);
    expect(general.tags).toContainEqual(['d', 'general']);
    expect(general.tags).toContainEqual(['r', 'https://nostr.world/']);
    expect(general.tags).toContainEqual(['expiration', '1700000000']);
    expect(general.tags).toContainEqual(['emoji', 'bch', 'https://example.com/bch.png']);

    const music = buildUserStatusTemplate({
      type: 'music',
      content: 'Intergalatic - Beastie Boys',
      url: 'spotify:search:Intergalatic%20-%20Beastie%20Boys',
    });
    expect(music.tags).toContainEqual(['d', 'music']);
    expect(music.tags).toContainEqual(['r', 'spotify:search:Intergalatic%20-%20Beastie%20Boys']);

    const other = buildUserStatusTemplate({ type: 'other', content: 'At the park' });
    expect(other.tags).toEqual([['d', 'other']]);

    const custom = buildUserStatusTemplate({ type: 'gaming', content: 'Playing' });
    expect(custom.tags).toEqual([['d', 'gaming']]);
  });

  it('preserves arbitrary custom d types with sanitization and bounds', () => {
    expect(buildUserStatusTemplate({ content: 'Busy', type: 'in a meeting' }).tags)
      .toEqual([['d', 'in a meeting']]);
    expect(buildUserStatusTemplate({ content: 'Busy', type: '  in\t a\nmeeting\u0000  ' }).tags)
      .toEqual([['d', 'in a meeting']]);
    expect(buildUserStatusTemplate({ content: 'x', type: '   ' }).tags).toEqual([['d', 'general']]);
    expect(buildUserStatusTemplate({ content: 'x', type: 'Bad Type!' }).tags).toEqual([['d', 'Bad Type!']]);
    expect(buildUserStatusTemplate({ content: 'x', type: 't'.repeat(100) }).tags)
      .toEqual([['d', 't'.repeat(64)]]);
    expect(buildClearStatusTemplate('in a meeting', 1).tags).toEqual([['d', 'in a meeting']]);
    expect(buildClearStatusTemplate('', 1).tags).toEqual([['d', 'general']]);
  });

  it('rejects invalid status inputs', () => {
    expect(() => buildUserStatusTemplate({ content: 'x', type: 123 as unknown as string })).toThrow(/type/);
    expect(() => buildUserStatusTemplate({ content: 'x', url: 'javascript:alert(1)' })).toThrow(/URL/);
    expect(() => buildUserStatusTemplate({ content: 'x', url: 'https://user:pass@example.com' })).toThrow(/URL/);
    expect(() => buildUserStatusTemplate({ content: 'x', expiration: 0 })).toThrow(/expiration/);
    expect(() => buildUserStatusTemplate({ content: 'x', expiration: 1.5 })).toThrow(/expiration/);
    expect(() => buildUserStatusTemplate({ content: 'x', emojiTags: [['emoji', 'bad name', 'https://example.com/a.png']] })).toThrow(/emoji/);
    expect(() => buildUserStatusTemplate({ content: 'x', emojiTags: [['note', 'bch', 'https://example.com/a.png']] })).toThrow(/emoji/);
    expect(() => buildUserStatusTemplate({ content: 'x'.repeat(1001) })).toThrow(/long/);
  });

  it('parses status events and ignores malformed tags', () => {
    const parsed = parseUserStatus({
      kind: STATUS_KIND,
      content: '  Listening  ',
      created_at: 100,
      pubkey,
      id: 'evt1',
      tags: [
        ['d', 'music'],
        ['r', 'javascript:alert(1)'],
        ['r', 'https://example.com/song'],
        ['expiration', 'bad'],
        ['expiration', '999'],
        ['emoji', 'bch', 'https://example.com/bch.png', '30030:' + 'b'.repeat(64) + ':set'],
        ['emoji', 'bad name', 'https://example.com/bad.png'],
        ['d', 'other'],
        ['tag-with-number', 1 as unknown as string],
      ],
    });
    expect(parsed).toMatchObject({
      type: 'music',
      content: 'Listening',
      url: 'https://example.com/song',
      expiration: 999,
      createdAt: 100,
      eventId: 'evt1',
      pubkey,
    });
    expect(parsed?.emojiTags).toEqual([
      ['emoji', 'bch', 'https://example.com/bch.png', '30030:' + 'b'.repeat(64) + ':set'],
    ]);

    expect(parseUserStatus({ kind: 1, content: 'x', tags: [] })).toBeNull();
    expect(parseUserStatus({ kind: STATUS_KIND, content: 123, tags: [] })).toBeNull();
    expect(parseUserStatus({ kind: STATUS_KIND, content: 'x', tags: [] })).toMatchObject({ type: 'general' });
    expect(parseUserStatus({ kind: STATUS_KIND, content: 'x', tags: [['d', '   ']] })).toMatchObject({ type: 'general' });
    expect(parseUserStatus({ kind: STATUS_KIND, content: 'x', tags: [['d', 'INVALID!']] })).toMatchObject({ type: 'INVALID!' });
    expect(parseUserStatus({ kind: STATUS_KIND, content: 'x', tags: [['d', 'in a meeting']] })).toMatchObject({ type: 'in a meeting' });
    expect(parseUserStatus({ kind: STATUS_KIND, content: 'x', tags: [['d', '  in\t a\nmeeting\u0000  ']] }))
      .toMatchObject({ type: 'in a meeting' });
    expect(parseUserStatus({ kind: STATUS_KIND, content: 'x', tags: [['d', 't'.repeat(100)]] })?.type)
      .toHaveLength(64);
  });

  it('supports clearing via empty content', () => {
    const cleared = buildClearStatusTemplate('general', 50);
    expect(cleared.content).toBe('');
    expect(cleared.tags).toEqual([['d', 'general']]);
    const parsed = parseUserStatus(cleared);
    expect(parsed && isStatusCleared(parsed)).toBe(true);
    expect(parsed && isStatusActive(parsed)).toBe(false);
    expect(safeStatusUrl('spotify:track:abc')).toBe('spotify:track:abc');
    expect(safeStatusUrl('javascript:alert(1)')).toBeNull();
  });

  it('filters expired statuses at the expiration boundary', () => {
    const status = { content: 'Now', expiration: 100 };
    expect(isStatusExpired(status, 99)).toBe(false);
    expect(isStatusExpired(status, 100)).toBe(true);
    expect(isStatusActive(status, 99)).toBe(true);
    expect(isStatusActive(status, 100)).toBe(false);
    expect(isStatusExpired({}, 100)).toBe(false);
  });

  it('keeps the newest status per d and lets newer clears suppress old values', () => {
    const events = [
      { kind: STATUS_KIND, pubkey, id: 'old', content: 'Old', created_at: 10, tags: [['d', 'general']] },
      { kind: STATUS_KIND, pubkey, id: 'new', content: 'New', created_at: 20, tags: [['d', 'general']] },
      { kind: STATUS_KIND, pubkey, id: 'music1', content: 'Song', created_at: 15, tags: [['d', 'music'], ['expiration', '500']] },
      { kind: STATUS_KIND, pubkey, id: 'clear', content: '', created_at: 30, tags: [['d', 'music']] },
      { kind: STATUS_KIND, pubkey: 'c'.repeat(64), id: 'other-user', content: 'Theirs', created_at: 99, tags: [['d', 'general']] },
    ];
    const active = latestStatusesByType(events, { pubkey, now: 100 });
    expect([...active.keys()]).toEqual(['general']);
    expect(active.get('general')?.content).toBe('New');
    expect(resolveDisplayStatus(events, { pubkey, now: 100 })?.content).toBe('New');
  });

  it('drops a type whose newest status is expired and picks newest active across types', () => {
    const events = [
      { kind: STATUS_KIND, pubkey, id: 'general', content: 'Working', created_at: 10, tags: [['d', 'general']] },
      { kind: STATUS_KIND, pubkey, id: 'music', content: 'Listening', created_at: 20, tags: [['d', 'music'], ['expiration', '150']] },
      { kind: STATUS_KIND, pubkey, id: 'other', content: 'Away', created_at: 15, tags: [['d', 'other']] },
    ];
    expect(latestStatusesByType(events, { pubkey, now: 200 }).get('music')).toBeUndefined();
    expect(resolveDisplayStatus(events, { pubkey, now: 200 })?.content).toBe('Away');
    expect(resolveDisplayStatus(events, { pubkey, now: 100 })?.content).toBe('Listening');

    const expired = [
      { kind: STATUS_KIND, pubkey, id: 'old', content: 'Alive', created_at: 10, tags: [['d', 'general']] },
      { kind: STATUS_KIND, pubkey, id: 'new', content: 'Bye', created_at: 20, tags: [['d', 'general'], ['expiration', '100']] },
    ];
    expect(latestStatusesByType(expired, { pubkey, now: 200 }).size).toBe(0);
  });

  it('breaks timestamp ties by lowest event id per NIP-01', () => {
    const events = [
      { kind: STATUS_KIND, pubkey, id: 'aaa', content: 'First', created_at: 10, tags: [['d', 'general']] },
      { kind: STATUS_KIND, pubkey, id: 'zzz', content: 'Second', created_at: 10, tags: [['d', 'general']] },
    ];
    expect(latestStatusesByType(events, { pubkey, now: 20 }).get('general')?.content).toBe('First');
    expect(resolveDisplayStatus(events, { pubkey, now: 20 })?.content).toBe('First');

    const acrossTypes = [
      { kind: STATUS_KIND, pubkey, id: 'zzz', content: 'Music', created_at: 10, tags: [['d', 'music']] },
      { kind: STATUS_KIND, pubkey, id: 'aaa', content: 'General', created_at: 10, tags: [['d', 'general']] },
    ];
    expect(resolveDisplayStatus(acrossTypes, { pubkey, now: 20 })?.content).toBe('General');
  });

  it('keeps custom d types distinct from general for clear and newest-per-d', () => {
    const events = [
      { kind: STATUS_KIND, pubkey, id: 'general', content: 'General', created_at: 10, tags: [['d', 'general']] },
      { kind: STATUS_KIND, pubkey, id: 'meeting', content: 'In a meeting', created_at: 20, tags: [['d', 'in a meeting']] },
      { kind: STATUS_KIND, pubkey, id: 'meeting-clear', content: '', created_at: 30, tags: [['d', 'in a meeting']] },
    ];
    const active = latestStatusesByType(events, { pubkey, now: 100 });
    expect(active.has('in a meeting')).toBe(false);
    expect(active.get('general')?.content).toBe('General');
    expect(resolveDisplayStatus(events, { pubkey, now: 100 })?.type).toBe('general');

    const generalCleared = [
      { kind: STATUS_KIND, pubkey, id: 'general-clear', content: '', created_at: 30, tags: [['d', 'general']] },
      { kind: STATUS_KIND, pubkey, id: 'meeting', content: 'In a meeting', created_at: 20, tags: [['d', 'in a meeting']] },
    ];
    expect(resolveDisplayStatus(generalCleared, { pubkey, now: 100 })?.type).toBe('in a meeting');

    const customNewest = [
      { kind: STATUS_KIND, pubkey, id: 'meeting-old', content: 'Old meeting', created_at: 10, tags: [['d', 'in a meeting']] },
      { kind: STATUS_KIND, pubkey, id: 'meeting-new', content: 'New meeting', created_at: 20, tags: [['d', 'in a meeting']] },
    ];
    expect(latestStatusesByType(customNewest, { pubkey, now: 100 }).size).toBe(1);
    expect(latestStatusesByType(customNewest, { pubkey, now: 100 }).get('in a meeting')?.content).toBe('New meeting');
  });
});
