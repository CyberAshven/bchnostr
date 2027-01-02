import { describe, expect, it } from 'vitest';
import { buildProxyTag, parseProxyTag, parseProxyTags } from './nip48';

describe('NIP-48 bridged events', () => {
  it('parses ActivityPub, web, AT Protocol and RSS proxy tags', () => {
    const activitypub = parseProxyTag([
      ['proxy', 'https://gleasonator.com/objects/8f6fac53-4f66-4c6e-ac7d-92e5e78c3e79', 'activitypub'],
    ]);
    expect(activitypub).toMatchObject({
      kind: 'activitypub',
      protocol: 'activitypub',
      protocolLabel: 'ActivityPub',
      url: 'https://gleasonator.com/objects/8f6fac53-4f66-4c6e-ac7d-92e5e78c3e79',
      host: 'gleasonator.com',
    });

    const web = parseProxyTag([['proxy', 'https://twitter.com/jack/status/20', 'web']]);
    expect(web).toMatchObject({ kind: 'web', protocolLabel: 'Web', host: 'twitter.com' });

    const atproto = parseProxyTag([
      ['proxy', 'at://did:plc:zhbjlbmir5dganqhueg7y4i3/app.bsky.feed.post/3jt5hlibeol2i', 'atproto'],
    ]);
    expect(atproto).toMatchObject({
      kind: 'atproto',
      protocolLabel: 'AT Protocol',
      url: 'https://bsky.app/profile/did:plc:zhbjlbmir5dganqhueg7y4i3/post/3jt5hlibeol2i',
      host: 'bsky.app',
    });

    const rss = parseProxyTag([
      ['proxy', 'https://soapbox.pub/rss/feed.xml#https%3A%2F%2Fsoapbox.pub%2Fblog%2Fmostr-fediverse-nostr-bridge', 'rss'],
    ]);
    expect(rss).toMatchObject({
      kind: 'rss',
      protocolLabel: 'RSS',
      url: 'https://soapbox.pub/rss/feed.xml#https%3A%2F%2Fsoapbox.pub%2Fblog%2Fmostr-fediverse-nostr-bridge',
      host: 'soapbox.pub',
    });
  });

  it('keeps unknown protocols labeled but only allows safe http(s) links', () => {
    const custom = parseProxyTag([['proxy', 'https://example.com/post/1', 'Some-Bridge']]);
    expect(custom).toMatchObject({
      protocol: 'some-bridge',
      kind: 'unknown',
      protocolLabel: 'Some-bridge',
      url: 'https://example.com/post/1',
      host: 'example.com',
    });

    const unsafe = parseProxyTag([['proxy', 'javascript:alert(1)', 'web']]);
    expect(unsafe).toMatchObject({ protocol: 'web', kind: 'web', url: null, label: 'Web' });
    expect(unsafe).not.toHaveProperty('host');

    const credentials = parseProxyTag([['proxy', 'https://user:pass@example.com/x', 'activitypub']]);
    expect(credentials?.url).toBeNull();

    const data = parseProxyTag([['proxy', 'data:text/plain,hi', 'web']]);
    expect(data?.url).toBeNull();
  });

  it('ignores malformed proxy tags and returns the first valid one', () => {
    expect(parseProxyTag(undefined)).toBeNull();
    expect(parseProxyTag([])).toBeNull();
    expect(parseProxyTag([['proxy', 'https://example.com', 'bad protocol!']])).toBeNull();
    expect(parseProxyTag([['proxy', 'https://example.com']])).toBeNull();
    expect(parseProxyTag([['proxy', '', 'web']])).toBeNull();
    expect(parseProxyTag([['proxy', 'x'.repeat(2049), 'web']])).toBeNull();
    const first = parseProxyTag([
      ['proxy', 'https://bad.example', 'bad protocol!'],
      ['proxy', 'http://first.example/post', 'web'],
      ['proxy', 'https://second.example/post', 'activitypub'],
    ]);
    expect(first?.url).toBe('http://first.example/post');
    expect(parseProxyTags([
      ['proxy', 'at://bad-uri', 'atproto'],
      ['proxy', 'https://second.example/post', 'activitypub'],
    ])).toHaveLength(2);
    expect(parseProxyTags([['proxy', 'at://bad-uri', 'atproto']])[0]).toMatchObject({
      kind: 'atproto',
      url: null,
    });
  });

  it('builds sanitized proxy tags', () => {
    expect(buildProxyTag(' https://example.com/post ', 'ActivityPub')).toEqual([
      'proxy',
      'https://example.com/post',
      'activitypub',
    ]);
    expect(() => buildProxyTag('', 'web')).toThrow(/id/);
    expect(() => buildProxyTag('https://example.com', 'bad protocol')).toThrow(/protocol/);
  });
});
