import { describe, expect, it } from 'vitest';
import {
  BCHAT_TAG,
  addBchatCompatTag,
  addBchatProfileTags,
  contentHasBchatHashtag,
  isBchatTagged,
  needsBchatCompatTag,
} from './bchat';

describe('bChat compatibility tags', () => {
  it('detects bChat events by their uppercase t tag', () => {
    expect(isBchatTagged([['t', 'BCHAT']])).toBe(true);
    expect(isBchatTagged([['t', 'bchat']])).toBe(false);
    expect(isBchatTagged([['t', 'bchnostr'], ['e', 'abc']])).toBe(false);
    expect(isBchatTagged(null)).toBe(false);
  });

  it('detects #BCHAT hashtags case-insensitively as whole hashtags', () => {
    expect(contentHasBchatHashtag('hello #BCHAT')).toBe(true);
    expect(contentHasBchatHashtag('hello #bchat')).toBe(true);
    expect(contentHasBchatHashtag('#BCHAT and #bch')).toBe(true);
    expect(contentHasBchatHashtag('#bchatty')).toBe(false);
    expect(contentHasBchatHashtag('no hashtag')).toBe(false);
  });

  it('adds the uppercase tag for #BCHAT content and bChat parents', () => {
    const fromHashtag: string[][] = [['t', 'bchat'], ['t', 'bchnostr']];
    expect(addBchatCompatTag(fromHashtag, 'posting on #BCHAT')).toBe(true);
    expect(fromHashtag).toContainEqual(['t', BCHAT_TAG]);

    const fromParent: string[][] = [['e', 'abc', '', 'reply']];
    expect(addBchatCompatTag(fromParent, 'reply without hashtag', [['t', 'BCHAT']])).toBe(true);
    expect(fromParent).toContainEqual(['t', BCHAT_TAG]);
    expect(needsBchatCompatTag('reply without hashtag', [['t', 'BCHAT']])).toBe(true);
  });

  it('adds bChat profile and cashaddr tags without duplicates', () => {
    const tags: string[][] = [];
    addBchatProfileTags(tags, {
      name: 'browseralice',
      displayName: 'Browser Alice',
      picture: 'https://browser.example.com/avatar.png',
      bchAddress: 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a',
    });
    expect(tags).toEqual([
      ['name', 'browseralice'],
      ['handle', 'Browser Alice'],
      ['profilePic', 'https://browser.example.com/avatar.png'],
      ['cashaddr', 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a'],
    ]);
    addBchatProfileTags(tags, { name: 'other', picture: 'javascript:alert(1)' });
    expect(tags).toEqual([
      ['name', 'browseralice'],
      ['handle', 'Browser Alice'],
      ['profilePic', 'https://browser.example.com/avatar.png'],
      ['cashaddr', 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a'],
    ]);
  });

  it('does not duplicate the tag or add it to unrelated events', () => {
    const already: string[][] = [['t', BCHAT_TAG]];
    expect(addBchatCompatTag(already, '#BCHAT')).toBe(false);
    expect(already.filter((tag) => tag[0] === 't' && tag[1] === BCHAT_TAG)).toHaveLength(1);

    const unrelated: string[][] = [['t', 'bchnostr']];
    expect(addBchatCompatTag(unrelated, 'plain post', [['t', 'bchnostr']])).toBe(false);
    expect(unrelated).toEqual([['t', 'bchnostr']]);
  });
});
