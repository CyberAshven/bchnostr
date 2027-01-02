import { describe, expect, it } from 'vitest';
import {
  WEB_BOOKMARK_DELETE_KIND,
  WEB_BOOKMARK_KIND,
  bookmarkHref,
  buildWebBookmarkDeleteTemplate,
  buildWebBookmarkTemplate,
  normalizeBookmarkUri,
  parseWebBookmark,
  webBookmarkAddress,
} from './nipB0';

const PUBKEY = '2729620da105979b22acfdfe9585274a78c282869b493abfa4120d3af2061298';

describe('NIP-B0 URI normalization and safe hrefs', () => {
  it('strips https:// but keeps http:// and normalizes host/ports', () => {
    expect(normalizeBookmarkUri('https://alice.blog/post')).toBe('alice.blog/post');
    expect(normalizeBookmarkUri('https://Alice.Blog:443/post?x=1#top')).toBe('alice.blog/post?x=1#top');
    expect(normalizeBookmarkUri('http://alice.blog/post')).toBe('http://alice.blog/post');
    expect(normalizeBookmarkUri('http://alice.blog:80')).toBe('http://alice.blog');
    expect(normalizeBookmarkUri('alice.blog/post')).toBe('alice.blog/post');
    expect(normalizeBookmarkUri('https://alice.blog/')).toBe('alice.blog');
  });

  it('rejects non-http(s), credentials and hostile schemes', () => {
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'ftp://alice.blog/file',
      'file:///etc/passwd',
      'ws://alice.blog/socket',
      'https://user:pass@alice.blog/post',
      'https://alice.blog/has space',
      '//alice.blog/post',
      '',
      'https://' + 'a'.repeat(2100),
    ]) {
      expect(normalizeBookmarkUri(bad)).toBeNull();
    }
    expect(normalizeBookmarkUri(null)).toBeNull();
    expect(normalizeBookmarkUri(123)).toBeNull();
  });

  it('reconstructs safe http(s) hrefs only', () => {
    expect(bookmarkHref('alice.blog/post')).toBe('https://alice.blog/post');
    expect(bookmarkHref('http://alice.blog/post')).toBe('http://alice.blog/post');
    expect(bookmarkHref('https://alice.blog/post')).toBe('https://alice.blog/post');
    expect(bookmarkHref('alice.blog')).toBe('https://alice.blog/');
    expect(bookmarkHref('javascript:alert(1)')).toBeNull();
    expect(bookmarkHref('https://evil@alice.blog/')).toBeNull();
    expect(bookmarkHref('alice.blog/with%20space')).toBe('https://alice.blog/with%20space');
    expect(bookmarkHref('')).toBeNull();
  });
});

describe('NIP-B0 kind 39701 bookmarks', () => {
  it('builds and parses title, description, published_at and t tags', () => {
    const template = buildWebBookmarkTemplate({
      url: 'https://alice.blog/post',
      title: 'Blog insights by Alice',
      description: 'A marvelous insight about blogs.',
      topics: ['post', '#insight', 'POST'],
      publishedAt: 1738863000,
      createdAt: 1738869705,
    });
    expect(template.kind).toBe(WEB_BOOKMARK_KIND);
    expect(template.created_at).toBe(1738869705);
    expect(template.tags).toEqual([
      ['d', 'alice.blog/post'],
      ['published_at', '1738863000'],
      ['title', 'Blog insights by Alice'],
      ['t', 'post'],
      ['t', 'insight'],
    ]);
    expect(template.content).toBe('A marvelous insight about blogs.');

    const parsed = parseWebBookmark({
      ...template,
      id: 'd7a92714f81d0f712e715556aee69ea6da6bfb287e6baf794a095d301d603ec7',
      pubkey: PUBKEY,
    });
    expect(parsed).toMatchObject({
      kind: WEB_BOOKMARK_KIND,
      rawD: 'alice.blog/post',
      d: 'alice.blog/post',
      href: 'https://alice.blog/post',
      title: 'Blog insights by Alice',
      description: 'A marvelous insight about blogs.',
      publishedAt: 1738863000,
      topics: ['post', 'insight'],
      createdAt: 1738869705,
      author: PUBKEY,
      address: `39701:${PUBKEY}:alice.blog/post`,
    });
  });

  it('preserves raw d coordinates while normalizing display/href values', () => {
    const httpTemplate = buildWebBookmarkTemplate({ url: 'http://example.com/page', description: '' });
    expect(httpTemplate.tags[0]).toEqual(['d', 'http://example.com/page']);
    expect(parseWebBookmark(httpTemplate)?.href).toBe('http://example.com/page');
    expect(parseWebBookmark(httpTemplate)?.rawD).toBe('http://example.com/page');

    const rawHttps = {
      kind: WEB_BOOKMARK_KIND,
      created_at: 10,
      content: '',
      tags: [['d', 'https://alice.blog/post']],
      pubkey: PUBKEY,
    };
    const parsed = parseWebBookmark(rawHttps);
    expect(parsed).toMatchObject({
      rawD: 'https://alice.blog/post',
      d: 'alice.blog/post',
      href: 'https://alice.blog/post',
      address: `39701:${PUBKEY}:https://alice.blog/post`,
    });
    expect(webBookmarkAddress(PUBKEY, 'https://alice.blog/post')).toBe(`39701:${PUBKEY}:alice.blog/post`);
    expect(webBookmarkAddress(PUBKEY, 'https://alice.blog/post', { raw: true }))
      .toBe(`39701:${PUBKEY}:https://alice.blog/post`);
  });

  it('validates and bounds fields in builders and parsers', () => {
    expect(() => buildWebBookmarkTemplate({ url: 'javascript:alert(1)' })).toThrow(/http/i);
    expect(() => buildWebBookmarkTemplate({ url: 'https://alice.blog', title: 'x'.repeat(301) })).toThrow(/title/i);
    expect(() => buildWebBookmarkTemplate({ url: 'https://alice.blog', description: 'x'.repeat(10001) })).toThrow(/description/i);
    expect(() => buildWebBookmarkTemplate({ url: 'https://alice.blog', topics: ['bad topic'] })).toThrow(/topics/i);
    expect(() => buildWebBookmarkTemplate({ url: 'https://alice.blog', publishedAt: -1 })).toThrow(/published_at/i);

    expect(parseWebBookmark({ kind: WEB_BOOKMARK_KIND, created_at: 1, content: '', tags: [] })).toBeNull();
    expect(parseWebBookmark({ kind: 1, created_at: 1, content: '', tags: [['d', 'alice.blog']] })).toBeNull();
    expect(parseWebBookmark({ kind: WEB_BOOKMARK_KIND, created_at: 1, content: '', tags: [['d', 'javascript:alert(1)']] })).toBeNull();
    expect(parseWebBookmark({
      kind: WEB_BOOKMARK_KIND,
      created_at: 1,
      content: '',
      tags: [['d', 'alice.blog'], ['d', 'bob.blog']],
    })).toBeNull();
    const parsed = parseWebBookmark({
      kind: WEB_BOOKMARK_KIND,
      created_at: 1,
      content: 'text',
      tags: [['d', 'alice.blog'], ['published_at', 'not-a-number'], ['t', 'Good'], ['t', 'bad topic']],
      pubkey: 'not-hex',
    });
    expect(parsed).toMatchObject({ d: 'alice.blog', topics: ['good'], description: 'text' });
    expect(parsed?.publishedAt).toBeUndefined();
    expect(parsed?.author).toBeUndefined();
    expect(parsed?.address).toBeUndefined();
  });

  it('builds the address coordinate and kind 5 delete coordinate', () => {
    expect(webBookmarkAddress(PUBKEY, 'https://alice.blog/post')).toBe(`39701:${PUBKEY}:alice.blog/post`);
    expect(webBookmarkAddress('not-hex', 'alice.blog/post')).toBeNull();
    expect(webBookmarkAddress(PUBKEY, 'javascript:alert(1)')).toBeNull();

    const deletion = buildWebBookmarkDeleteTemplate({
      pubkey: PUBKEY,
      dOrUrl: 'https://alice.blog/post',
      reason: 'no longer needed',
      createdAt: 50,
    });
    expect(deletion.kind).toBe(WEB_BOOKMARK_DELETE_KIND);
    expect(deletion.created_at).toBe(50);
    expect(deletion.tags).toEqual([
      ['a', `39701:${PUBKEY}:alice.blog/post`],
      ['k', '39701'],
    ]);
    expect(() => buildWebBookmarkDeleteTemplate({ pubkey: PUBKEY, dOrUrl: 'javascript:alert(1)' })).toThrow();

    const rawDeletion = buildWebBookmarkDeleteTemplate({
      pubkey: PUBKEY,
      dOrUrl: 'https://alice.blog/post',
      raw: true,
      createdAt: 51,
    });
    expect(rawDeletion.tags[0]).toEqual(['a', `39701:${PUBKEY}:https://alice.blog/post`]);
  });
});
