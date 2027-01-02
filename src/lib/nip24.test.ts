import { describe, expect, it } from 'vitest';
import {
  PROFILE_STICKY_FIELDS,
  buildProfileMetadata,
  formatBirthday,
  isBotProfile,
  mergeHydratedProfile,
  normalizeWebsiteInput,
  parseBirthday,
  parseProfileMetadata,
  validateBirthday,
  validateProfileMetadata,
} from './nip24';

describe('NIP-24 profile metadata', () => {
  it('parses supported extras and preserves unknown fields', () => {
    const parsed = parseProfileMetadata(JSON.stringify({
      name: ' alice ',
      display_name: '  Alice BCH  ',
      about: 'Hi',
      picture: 'https://example.com/a.png',
      banner: 'https://example.com/b.jpg',
      website: 'https://alice.example.com',
      bot: true,
      birthday: { year: 1990, month: 5, day: 14 },
      nip05: 'alice@example.com',
      custom_field: { keep: true },
      displayName: 'Old',
      username: 'alice_old',
    }));
    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({
      name: 'alice',
      display_name: 'Alice BCH',
      banner: 'https://example.com/b.jpg',
      website: 'https://alice.example.com/',
      bot: true,
      birthday: { year: 1990, month: 5, day: 14 },
      custom_field: { keep: true },
    });
    expect(parsed).not.toHaveProperty('displayName');
    expect(parsed).not.toHaveProperty('username');
  });

  it('rejects malformed JSON and non-object inputs', () => {
    expect(parseProfileMetadata('{bad')).toBeNull();
    expect(parseProfileMetadata(null)).toBeNull();
    expect(parseProfileMetadata([])).toBeNull();
    expect(parseProfileMetadata('"string"')).toBeNull();
    expect(parseProfileMetadata(123)).toBeNull();
  });

  it('drops unsafe URLs and non-boolean bot flags', () => {
    const parsed = parseProfileMetadata({
      website: 'javascript:alert(1)',
      banner: 'data:image/png;base64,xxx',
      picture: 'https://user:pass@example.com/a.png',
      bot: 'yes',
    });
    expect(parsed).toEqual({});
  });

  it('validates partial birthdays and real calendar dates', () => {
    expect(parseBirthday({})).toBeNull();
    expect(parseBirthday({ month: 2, day: 29 })).toEqual({ month: 2, day: 29 });
    expect(parseBirthday({ year: 2024, month: 2, day: 29 })).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseBirthday({ year: 2023, month: 2, day: 29 })).toBeNull();
    expect(parseBirthday({ month: 13, day: 1 })).toBeNull();
    expect(parseBirthday({ month: 4, day: 31 })).toBeNull();
    expect(parseBirthday({ year: 1899, month: 1, day: 1 })).toBeNull();
    expect(parseBirthday({ year: new Date().getFullYear() + 1, month: 1, day: 1 })).toBeNull();
    expect(parseBirthday({ month: 1.5, day: 2 })).toBeNull();
    expect(validateBirthday({ month: 5, day: 14 })).toBe(true);
    expect(validateBirthday({})).toBe(false);
    expect(validateBirthday({ day: 32 })).toBe(false);
    const parsed = parseProfileMetadata({ birthday: { month: 13, day: 1 } });
    expect(parsed).not.toHaveProperty('birthday');
  });

  it('formats birthdays for display', () => {
    expect(formatBirthday({ year: 1990, month: 5, day: 14 })).toBe('May 14, 1990');
    expect(formatBirthday({ month: 5, day: 14 })).toBe('May 14');
    expect(formatBirthday({ year: 1990, month: 5 })).toBe('May 1990');
    expect(formatBirthday({ month: 5 })).toBe('May');
    expect(formatBirthday({ year: 1990 })).toBe('1990');
    expect(formatBirthday({ day: 14 })).toBe('Day 14');
    expect(formatBirthday({})).toBeNull();
    expect(formatBirthday(null)).toBeNull();
  });

  it('normalizes typed websites and rejects unsafe schemes', () => {
    expect(normalizeWebsiteInput('  ')).toBe('');
    expect(normalizeWebsiteInput('example.com')).toBe('https://example.com/');
    expect(normalizeWebsiteInput('http://example.com/path')).toBe('http://example.com/path');
    expect(normalizeWebsiteInput('javascript:alert(1)')).toBeNull();
    expect(normalizeWebsiteInput('ftp://example.com/file')).toBeNull();
  });

  it('validates raw profile metadata strictly', () => {
    expect(validateProfileMetadata({ name: 'alice', display_name: 'Alice', website: 'https://example.com' })).toBe(true);
    expect(validateProfileMetadata('{"name":"alice","bot":true}')).toBe(true);
    expect(validateProfileMetadata({ website: 'javascript:alert(1)' })).toBe(false);
    expect(validateProfileMetadata({ bot: 'true' })).toBe(false);
    expect(validateProfileMetadata({ birthday: { month: 14 } })).toBe(false);
    expect(validateProfileMetadata({ displayName: 'Alice' })).toBe(false);
    expect(validateProfileMetadata({ username: 'alice' })).toBe(false);
    expect(validateProfileMetadata('{bad')).toBe(false);
    expect(validateProfileMetadata([])).toBe(false);
  });

  it('builds updates over existing profiles while preserving unknown fields', () => {
    const built = buildProfileMetadata(
      JSON.stringify({
        name: 'old',
        custom_meta: { keep: 1 },
        displayName: 'Deprecated',
        username: 'deprecated_user',
        website: 'https://old.example.com',
        born_on: 'kept',
        _ts: 123,
        _savedAt: 456,
      }),
      {
        name: 'alice',
        display_name: 'Alice BCH',
        website: 'alice.example.com',
        bot: true,
        birthday: { month: 5, day: 14 },
        about: '',
      },
    );
    expect(built).toMatchObject({
      name: 'alice',
      display_name: 'Alice BCH',
      website: 'https://alice.example.com/',
      bot: true,
      birthday: { month: 5, day: 14 },
      custom_meta: { keep: 1 },
      born_on: 'kept',
    });
    expect(built).not.toHaveProperty('displayName');
    expect(built).not.toHaveProperty('username');
    expect(built).not.toHaveProperty('about');
    expect(built).not.toHaveProperty('_ts');
    expect(built).not.toHaveProperty('_savedAt');
    expect(validateProfileMetadata(built)).toBe(true);
  });

  it('clears optional fields and rejects invalid explicit values', () => {
    const cleared = buildProfileMetadata(
      { display_name: 'Alice', website: 'https://example.com', bot: true, birthday: { month: 1, day: 2 } },
      { display_name: ' ', website: '', bot: false, birthday: null },
    );
    expect(cleared).not.toHaveProperty('display_name');
    expect(cleared).not.toHaveProperty('website');
    expect(cleared).not.toHaveProperty('bot');
    expect(cleared).not.toHaveProperty('birthday');
    expect(() => buildProfileMetadata({}, { website: 'javascript:alert(1)' })).toThrow(/website/);
    expect(() => buildProfileMetadata({}, { banner: 'data:image/png;base64,xxx' })).toThrow(/banner/);
    expect(() => buildProfileMetadata({}, { birthday: { month: 13 } })).toThrow(/birthday/);
    expect(() => buildProfileMetadata({}, { birthday: { year: 2023, month: 2, day: 29 } })).toThrow(/birthday/);
    expect(() => buildProfileMetadata({}, { bot: 'yes' as unknown as boolean })).toThrow(/bot/);
  });

  it('exposes the bot flag helper', () => {
    expect(isBotProfile({ bot: true })).toBe(true);
    expect(isBotProfile({ bot: false })).toBe(false);
    expect(isBotProfile({})).toBe(false);
    expect(isBotProfile(null)).toBe(false);
  });

  it('only keeps identity fields sticky so website and banner deletions survive', () => {
    expect(PROFILE_STICKY_FIELDS).toEqual(['name', 'display_name', 'nip05', 'picture']);
    expect(PROFILE_STICKY_FIELDS).not.toContain('website');
    expect(PROFILE_STICKY_FIELDS).not.toContain('banner');
  });
});

describe('NIP-24 hydration cache merge', () => {
  it('reads bChat kind 0 cashaddr as the BCH address when bch_address is absent', () => {
    const updated = mergeHydratedProfile(
      {
        name: 'browseralice',
        display_name: 'Browser Alice',
        picture: 'https://browser.example.com/avatar.png',
        cashaddr: 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a',
      },
      {},
    );
    expect(updated.bchAddress).toBe('bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a');
  });

  it('writes both bch_address and bChat cashaddr from profile edits', () => {
    const built = buildProfileMetadata(
      { cashaddr: 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a' },
      {
        bch_address: 'qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a',
        cashaddr: 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a',
      },
    );
    expect(built.bch_address).toBe('qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a');
    expect(built.cashaddr).toBe('bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a');

    const cleared = buildProfileMetadata(built, { bch_address: '', cashaddr: '' });
    expect(cleared).not.toHaveProperty('bch_address');
    expect(cleared).not.toHaveProperty('cashaddr');
  });

  it('migrates a legacy cached name that was populated from display_name', () => {
    const updated = mergeHydratedProfile(
      { name: 'alice', display_name: 'Alice BCH' },
      { name: 'Alice BCH' },
    );
    expect(updated.name).toBe('alice');
    expect(updated.display_name).toBe('Alice BCH');
  });

  it('migrates when cached name equals either cached or relay display_name', () => {
    expect(mergeHydratedProfile(
      { name: 'alice', display_name: 'Alice BCH' },
      { name: 'Alice BCH', display_name: 'Alice BCH' },
    ).name).toBe('alice');

    expect(mergeHydratedProfile(
      { name: 'alice', display_name: 'Alice BCH' },
      { name: 'Alice BCH' },
    ).name).toBe('alice');

    expect(mergeHydratedProfile(
      { name: 'alice', display_name: 'Alice BCH' },
      { name: 'alice_local', display_name: 'Alice BCH' },
    ).name).toBe('alice_local');
  });

  it('never writes display_name into name when name is absent', () => {
    const updated = mergeHydratedProfile(
      { display_name: 'Alice BCH', picture: 'https://example.com/a.png' },
      {},
    );
    expect(updated.display_name).toBe('Alice BCH');
    expect(updated.name).toBeUndefined();
    expect(updated.picture).toBe('https://example.com/a.png');
  });

  it('fills local blanks from relay while preserving local values and unknown fields', () => {
    const updated = mergeHydratedProfile(
      {
        name: 'alice',
        display_name: 'Alice',
        about: 'relay bio',
        website: 'https://relay.example.com',
        bot: true,
      },
      {
        name: 'alice_local',
        picture: 'https://example.com/p.png',
        bot: false,
        custom_field: 'kept',
      },
    );
    expect(updated.name).toBe('alice_local');
    expect(updated.display_name).toBe('Alice');
    expect(updated.about).toBe('relay bio');
    expect(updated.picture).toBe('https://example.com/p.png');
    expect(updated.website).toBe('https://relay.example.com/');
    expect(updated.bot).toBe(false);
    expect(updated.custom_field).toBe('kept');
  });

  it('keeps a cleared birthday marker over an older relay birthday', () => {
    const relay = { name: 'alice', birthday: { year: 1990, month: 5, day: 14 } };
    expect(mergeHydratedProfile(relay, { name: 'alice', birthday: null }).birthday).toBeNull();
    expect(mergeHydratedProfile(
      relay,
      JSON.stringify({ name: 'alice', birthday: null }),
    ).birthday).toBeNull();
    expect(mergeHydratedProfile(relay, { name: 'alice' }).birthday)
      .toEqual({ year: 1990, month: 5, day: 14 });
  });

  it('treats website and banner as relay-authoritative so remote deletions survive', () => {
    const cleared = mergeHydratedProfile(
      { name: 'alice' },
      {
        name: 'alice',
        website: 'https://old.example.com',
        banner: 'https://old.example.com/banner.png',
      },
    );
    expect(cleared).not.toHaveProperty('website');
    expect(cleared).not.toHaveProperty('banner');

    const refreshed = mergeHydratedProfile(
      { name: 'alice', website: 'https://new.example.com' },
      {
        name: 'alice',
        website: 'https://old.example.com',
        banner: 'https://old.example.com/banner.png',
      },
    );
    expect(refreshed.website).toBe('https://new.example.com/');
    expect(refreshed).not.toHaveProperty('banner');
  });

  it('returns an empty merge when the relay profile has no usable fields', () => {
    expect(mergeHydratedProfile({ custom: true }, { name: 'cached' })).toEqual({});
    expect(mergeHydratedProfile('{bad', { name: 'cached' })).toEqual({});
    expect(mergeHydratedProfile(null, { name: 'cached' })).toEqual({});
  });
});
