import { describe, expect, it } from 'vitest';
import { buildMagnetUri, buildTorrentCommentTemplate, buildTorrentTemplate, externalIdUrl, parseTorrentEvent } from './nip35';

const HASH = 'a'.repeat(40);

describe('NIP-35 torrents', () => {
  it('builds and parses kind 2003 torrent metadata', () => {
    const template = buildTorrentTemplate({
      title: 'BCH Documentary',
      infoHash: HASH.toUpperCase(),
      description: 'A film about Bitcoin Cash',
      files: [{ name: 'video.mp4', size: 1024 }, { name: 'notes.txt' }],
      trackers: ['udp://tracker.example:1337'],
      tags: ['Movie', '4K'],
      externalIds: ['imdb:tt1234567', 'tmdb:movie:42'],
      createdAt: 1700000000,
    });
    expect(template.kind).toBe(2003);
    expect(template.tags).toContainEqual(['x', HASH]);
    expect(template.tags).toContainEqual(['file', 'video.mp4', '1024']);
    expect(template.tags).toContainEqual(['t', 'movie']);
    expect(template.tags).toContainEqual(['alt', 'Torrent: BCH Documentary']);
    const parsed = parseTorrentEvent({ kind: template.kind, content: template.content, tags: template.tags });
    expect(parsed).toMatchObject({
      title: 'BCH Documentary',
      infoHash: HASH,
      infoHashVersion: 1,
      description: 'A film about Bitcoin Cash',
      files: [{ name: 'video.mp4', size: 1024 }, { name: 'notes.txt' }],
      trackers: ['udp://tracker.example:1337'],
      tags: ['movie', '4k'],
    });
    expect(parsed?.magnet).toContain(`xt=urn%3Abtih%3A${HASH}`);
    expect(parsed?.magnet).toContain('tr=udp%3A%2F%2Ftracker.example%3A1337');
    expect(parsed?.externalIds.map((id) => id.raw)).toEqual(['imdb:tt1234567', 'tmdb:movie:42']);
  });

  it('validates hashes, tracker schemes and file sizes', () => {
    expect(() => buildTorrentTemplate({ title: 'Bad', infoHash: 'xyz' })).toThrow(/hash/i);
    expect(() => buildTorrentTemplate({ title: 'Bad', infoHash: HASH, trackers: ['ftp://tracker'] })).toThrow(/Tracker/i);
    expect(() => buildTorrentTemplate({ title: 'Bad', infoHash: HASH, files: [{ name: 'a', size: -1 }] })).toThrow(/file size/i);
    expect(() => buildTorrentTemplate({ title: ' ', infoHash: HASH })).toThrow(/title/i);
    expect(buildMagnetUri({ title: 'V2', infoHash: 'b'.repeat(64) })).toContain('urn%3Abtmh%3A1220' + 'b'.repeat(64));
  });

  it('maps external ids and builds kind 2004 NIP-10 comments', () => {
    expect(externalIdUrl({ prefix: 'imdb', value: 'tt123', raw: 'imdb:tt123' })).toBe('https://www.imdb.com/title/tt123/');
    expect(externalIdUrl({ prefix: 'tmdb', value: 'tv:99', raw: 'tmdb:tv:99' })).toBe('https://www.themoviedb.org/tv/99');
    expect(externalIdUrl({ prefix: 'unknown', value: 'x', raw: 'unknown:x' })).toBeNull();
    const torrentId = 'c'.repeat(64);
    const author = 'd'.repeat(64);
    const reply = buildTorrentCommentTemplate({
      content: 'Thanks',
      torrentId,
      torrentAuthor: author,
      parentId: 'e'.repeat(64),
      parentAuthor: 'f'.repeat(64),
      createdAt: 1,
    });
    expect(reply.kind).toBe(2004);
    expect(reply.tags).toEqual([
      ['e', torrentId, '', 'root'],
      ['e', 'e'.repeat(64), '', 'reply'],
      ['p', author],
      ['p', 'f'.repeat(64)],
    ]);
    expect(() => buildTorrentCommentTemplate({ content: '', torrentId, torrentAuthor: author })).toThrow();
  });
});
