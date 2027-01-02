import { describe, expect, it } from 'vitest';
import { nip19 } from 'nostr-tools';
import {
  NSITE_NAMED_KIND,
  NSITE_ROOT_KIND,
  NSITE_SNAPSHOT_KIND,
  base36ToBytes32,
  base36ToPubkey,
  blossomBlobUrl,
  buildNamedSiteTemplate,
  buildRootSiteTemplate,
  buildSnapshotTemplate,
  bytesToBase36Fixed32,
  canonicalNsiteUrl,
  computeAggregateHash,
  eventIdToBase36,
  isValidNsitePath,
  namedSiteLabel,
  namedSiteUrl,
  nsiteUrlForManifest,
  parseNsiteHostname,
  parseNsiteLabel,
  parseNsiteManifest,
  parseNsitePathTags,
  pubkeyToBase36,
  resolveNsitePath,
  rootSiteLabel,
  rootSiteUrl,
  snapshotLabel,
  snapshotUrl,
  verifyNsiteBlobHash,
} from './nip5A';

const PUBKEY = '266815e0c9210dfa324c6cba3573b14bee49da4209a9456f9484e5106cd408a5';
const OTHER = '9f6815e0c9210dfa324c6cba3573b14bee49da4209a9456f9484e5106cd400ff';
const HASH_INDEX = '186ea5fd14e88fd1ac49351759e7ab906fa94892002b60bf7f5a428f28ca1c99';
const HASH_FAVICON = 'fedcba0987654321fedcba0987654321fedcba0987654321fedcba0987654321';
const HASH_OTHER = 'a1b2c3d4e5f6789012345678901234567890abcdef1234567890abcdef123456';

describe('NIP-5A aggregate hash', () => {
  it('matches the spec vector and is order independent', () => {
    const paths = [
      { path: '/index.html', sha256: HASH_INDEX },
      { path: '/favicon.ico', sha256: HASH_FAVICON },
    ];
    expect(computeAggregateHash(paths)).toBe('c2ff582b672a4c689c5e1753528f03dd31b95ec1fdcc3d82d25e7d91e8769638');
    expect(computeAggregateHash([...paths].reverse())).toBe('c2ff582b672a4c689c5e1753528f03dd31b95ec1fdcc3d82d25e7d91e8769638');
    expect(() => computeAggregateHash([])).toThrow();
    expect(() => computeAggregateHash([paths[0], paths[0]])).toThrow(/Duplicate/);
  });

  it('ignores non-path tags and app fields', () => {
    const root = buildRootSiteTemplate({
      paths: [{ path: '/index.html', sha256: HASH_INDEX }, { path: '/favicon.ico', sha256: HASH_FAVICON }],
      title: 'Site A',
      servers: ['https://blossom.example.com'],
    });
    const other = buildRootSiteTemplate({
      paths: [{ path: '/favicon.ico', sha256: HASH_FAVICON }, { path: '/index.html', sha256: HASH_INDEX }],
      title: 'Different title',
      description: 'Different description',
      apps: [{ address: `31990:${PUBKEY}:app`, relay: 'wss://relay.example.com' }],
    });
    expect(parseNsiteManifest(root)?.aggregateHash).toBe(parseNsiteManifest(other)?.aggregateHash);
  });
});

describe('NIP-5A manifests and snapshots', () => {
  it('builds and parses root 15128 without a d tag', () => {
    const template = buildRootSiteTemplate({
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      title: 'Root site',
      description: 'Hello',
      servers: ['https://blossom.example.com/'],
      apps: [{ address: `31990:${PUBKEY}:my-app`, relay: 'wss://relay.example.com' }],
      source: 'https://github.com/example/site',
      createdAt: 100,
    });
    expect(template.kind).toBe(NSITE_ROOT_KIND);
    expect(template.tags.some((tag) => tag[0] === 'd')).toBe(false);
    expect(template.tags).toContainEqual(['server', 'https://blossom.example.com']);
    expect(template.tags).toContainEqual(['x', computeAggregateHash([{ path: '/index.html', sha256: HASH_INDEX }]), 'aggregate']);
    const parsed = parseNsiteManifest({ ...template, pubkey: PUBKEY, id: '1'.repeat(64) });
    expect(parsed).toMatchObject({
      kind: NSITE_ROOT_KIND,
      title: 'Root site',
      description: 'Hello',
      servers: ['https://blossom.example.com'],
      source: 'https://github.com/example/site',
      createdAt: 100,
    });
    expect(parsed?.apps[0]).toMatchObject({ kind: 31990, pubkey: PUBKEY, dTag: 'my-app', relay: 'wss://relay.example.com/' });

    const withD = { ...template, tags: [['d', 'root'], ...template.tags] };
    expect(parseNsiteManifest(withD)).toBeNull();
  });

  it('validates named 35128 d tags and rejects bad identifiers', () => {
    const template = buildNamedSiteTemplate({
      identifier: 'blog',
      paths: [{ path: '/post.html', sha256: HASH_OTHER }],
      title: 'Blog',
      createdAt: 200,
    });
    expect(template.kind).toBe(NSITE_NAMED_KIND);
    expect(template.tags).toContainEqual(['d', 'blog']);
    expect(parseNsiteManifest(template)?.identifier).toBe('blog');
    expect(() => buildNamedSiteTemplate({
      identifier: 'toolongidentifier',
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
    })).toThrow();
    expect(() => buildNamedSiteTemplate({
      identifier: 'bad-',
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
    })).toThrow();
    expect(() => buildNamedSiteTemplate({
      identifier: 'Bad',
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
    })).toThrow();
    const wrongD = { ...template, tags: template.tags.map((tag) => tag[0] === 'd' ? ['d', 'blog-'] : tag) };
    expect(parseNsiteManifest(wrongD)).toBeNull();
  });

  it('validates strict path tags and hashes', () => {
    expect(isValidNsitePath('/index.html')).toBe(true);
    expect(isValidNsitePath('/dir/app.min.js')).toBe(true);
    expect(isValidNsitePath('index.html')).toBe(false);
    expect(isValidNsitePath('/dir/')).toBe(false);
    expect(isValidNsitePath('/../secret.txt')).toBe(false);
    expect(isValidNsitePath('/noext')).toBe(false);
    expect(parseNsitePathTags([['path', '/index.html', 'ABC']])).toBeNull();
    expect(parseNsitePathTags([['path', '/index.html', HASH_INDEX, 'extra']])).toBeNull();
    expect(() => buildRootSiteTemplate({
      paths: [{ path: '/index.html', sha256: HASH_INDEX }, { path: '/index.html', sha256: HASH_OTHER }],
    })).toThrow(/Duplicate/);
  });

  it('builds snapshot 5128 with exactly one matching x and a parent a tag plus lineage', () => {
    const parent = `35128:${PUBKEY}:blog`;
    const snapshot = buildSnapshotTemplate({
      sourceAddress: parent,
      origin: `35128:${OTHER}:blog`,
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      title: 'Snapshot v1',
      createdAt: 300,
    });
    expect(snapshot.kind).toBe(NSITE_SNAPSHOT_KIND);
    expect(snapshot.tags.filter((tag) => tag[0] === 'x')).toHaveLength(1);
    expect(snapshot.tags).toContainEqual(['a', parent]);
    expect(snapshot.tags).toContainEqual(['A', `35128:${OTHER}:blog`]);
    const parsed = parseNsiteManifest(snapshot);
    expect(parsed).toMatchObject({
      kind: NSITE_SNAPSHOT_KIND,
      lineage: { parent, origin: `35128:${OTHER}:blog` },
    });
    const missingX = { ...snapshot, tags: snapshot.tags.filter((tag) => tag[0] !== 'x') };
    expect(parseNsiteManifest(missingX)).toBeNull();
    const wrongX = {
      ...snapshot,
      tags: snapshot.tags.map((tag) => tag[0] === 'x' ? ['x', HASH_FAVICON, 'aggregate'] : tag),
    };
    expect(parseNsiteManifest(wrongX)).toBeNull();
    const missingA = { ...snapshot, tags: snapshot.tags.filter((tag) => tag[0] !== 'a') };
    expect(parseNsiteManifest(missingA)).toBeNull();
    expect(() => buildSnapshotTemplate({
      sourceAddress: `9:${PUBKEY}:bad`,
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
    })).toThrow();
    expect(buildSnapshotTemplate({
      sourceAddress: `15128:${PUBKEY}:`,
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      aggregateHash: computeAggregateHash([{ path: '/index.html', sha256: HASH_INDEX }]),
    })).toBeDefined();
    expect(() => buildSnapshotTemplate({
      sourceAddress: `15128:${PUBKEY}:`,
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      aggregateHash: HASH_FAVICON,
    })).toThrow();
  });

  it('validates copied lineage pairs, servers, apps and source URLs', () => {
    const lineage = { parent: `35128:${PUBKEY}:blog`, origin: `35128:${OTHER}:blog` };
    const copied = buildNamedSiteTemplate({
      identifier: 'copy',
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      lineage,
      source: `nostr://${nip19.naddrEncode({ identifier: 'repo', pubkey: PUBKEY, kind: 30617 })}`,
      apps: [{ address: `32267:${PUBKEY}:com.example.app`, relay: 'wss://relay.example.com' }],
    });
    expect(parseNsiteManifest(copied)?.lineage).toEqual(lineage);
    expect(copied.tags.find((tag) => tag[0] === 'source')?.[1]).toMatch(/^nostr:\/\/naddr1/);
    const onlyOne = copied.tags.filter((tag) => tag[0] !== 'A');
    expect(parseNsiteManifest({ ...copied, tags: onlyOne })).toBeNull();
    expect(() => buildRootSiteTemplate({
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      servers: ['http://blossom.example.com'],
    })).toThrow(/https/);
    expect(() => buildRootSiteTemplate({
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      apps: [{ address: `9:${PUBKEY}:app`, relay: 'wss://relay.example.com' }],
    })).toThrow(/addressable/);
    expect(() => buildRootSiteTemplate({
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      apps: [{ address: `31990:${PUBKEY}:app`, relay: 'wss://relay.bchnostr.com' }],
    })).toThrow(/relay/);
    expect(() => buildRootSiteTemplate({
      paths: [{ path: '/index.html', sha256: HASH_INDEX }],
      source: 'http://github.com/example/site',
    })).toThrow(/source/);
    const badServer = { ...copied, tags: copied.tags.map((tag) => tag[0] === 'server' ? ['server', 'http://x.example.com'] : tag).concat([['server', 'http://x.example.com']]) };
    expect(parseNsiteManifest(badServer)).toBeNull();
  });
});

describe('NIP-5A base36, canonical hosts and path resolution', () => {
  it('encodes and decodes 32-byte values as 50-char base36', () => {
    const zero = new Uint8Array(32);
    expect(bytesToBase36Fixed32(zero)).toBe('0'.repeat(50));
    expect(base36ToBytes32('0'.repeat(50))).toEqual(zero);
    const max = new Uint8Array(32).fill(0xff);
    const encoded = bytesToBase36Fixed32(max)!;
    expect(encoded).toHaveLength(50);
    expect(base36ToBytes32(encoded)).toEqual(max);
    expect(pubkeyToBase36(PUBKEY)).toHaveLength(50);
    expect(base36ToPubkey(pubkeyToBase36(PUBKEY)!)).toBe(PUBKEY);
    expect(eventIdToBase36(HASH_INDEX)).toHaveLength(50);
    expect(base36ToBytes32('UPPER')).toBeNull();
  });

  it('builds canonical root, named and snapshot labels/URLs', () => {
    const npub = nip19.npubEncode(PUBKEY);
    expect(rootSiteLabel(PUBKEY)).toBe(npub);
    expect(rootSiteUrl(PUBKEY)).toBe(`https://${npub}.nsite-host.com`);
    const named = namedSiteLabel(PUBKEY, 'blog')!;
    expect(named).toBe(`${pubkeyToBase36(PUBKEY)}blog`);
    expect(namedSiteUrl(PUBKEY, 'blog')).toBe(`https://${named}.nsite-host.com`);
    const snap = snapshotLabel('9f8e7d6c5b4a39281716151413121110ffeeddccbbaa99887766554433221100')!;
    expect(snap).toBe(`v${eventIdToBase36('9f8e7d6c5b4a39281716151413121110ffeeddccbbaa99887766554433221100')}`);
    expect(snapshotUrl('9f8e7d6c5b4a39281716151413121110ffeeddccbbaa99887766554433221100')).toBe(`https://${snap}.nsite-host.com`);
    expect(canonicalNsiteUrl(named, 'nsite.lol')).toBe(`https://${named}.nsite.lol`);
    expect(namedSiteLabel(PUBKEY, 'bad-')).toBeNull();

    expect(parseNsiteLabel(npub)).toEqual({ type: 'root', pubkey: PUBKEY, npub });
    expect(parseNsiteLabel(named)).toMatchObject({ type: 'named', pubkey: PUBKEY, dTag: 'blog' });
    expect(parseNsiteLabel(snap)).toEqual({ type: 'snapshot', eventId: '9f8e7d6c5b4a39281716151413121110ffeeddccbbaa99887766554433221100', snapshotIdB36: snap.slice(1) });
    expect(parseNsiteLabel(`${half()}-`)).toBeNull();
    expect(parseNsiteHostname(`${named}.nsite-host.com`)).toMatchObject({ type: 'named', dTag: 'blog' });
    expect(parseNsiteHostname(`nsite-host.com`)).toBeNull();
    expect(parseNsiteHostname(`a.b.${named}.nsite-host.com`)).toBeNull();
    expect(parseNsiteHostname(`${named}.example.com`)).toBeNull();

    const manifest = parseNsiteManifest(buildNamedSiteTemplate({
      identifier: 'blog', paths: [{ path: '/index.html', sha256: HASH_INDEX }],
    }));
    const withPubkey = parseNsiteManifest({
      ...buildNamedSiteTemplate({ identifier: 'blog', paths: [{ path: '/index.html', sha256: HASH_INDEX }] }),
      pubkey: PUBKEY,
    });
    expect(manifest).not.toBeNull();
    expect(withPubkey && nsiteUrlForManifest(withPubkey, 'nsite.lol')).toBe(`https://${named}.nsite.lol`);
  });

  it('resolves exact paths, index fallbacks and /404.html fallback', () => {
    const paths = [
      { path: '/index.html', sha256: HASH_INDEX },
      { path: '/blog/index.html', sha256: HASH_OTHER },
      { path: '/about.html', sha256: HASH_FAVICON },
      { path: '/404.html', sha256: HASH_OTHER },
    ];
    expect(resolveNsitePath(paths, '/')).toMatchObject({ resolvedPath: '/index.html', sha256: HASH_INDEX, fallback: 'index' });
    expect(resolveNsitePath(paths, '/blog/')).toMatchObject({ resolvedPath: '/blog/index.html', fallback: 'index' });
    expect(resolveNsitePath(paths, '/blog')).toMatchObject({ resolvedPath: '/blog/index.html', fallback: 'index' });
    expect(resolveNsitePath(paths, '/about.html')).toMatchObject({ resolvedPath: '/about.html', sha256: HASH_FAVICON, fallback: 'exact' });
    expect(resolveNsitePath(paths, '/about.html?x=1')).toMatchObject({ resolvedPath: '/about.html', fallback: 'exact' });
    expect(resolveNsitePath(paths, '/missing.html')).toMatchObject({ resolvedPath: '/404.html', fallback: '404' });
    expect(resolveNsitePath([{ path: '/index.html', sha256: HASH_INDEX }], '/missing.html')).toBeNull();
    expect(resolveNsitePath(paths, '/../secret.html')).toBeNull();
  });

  it('builds safe Blossom blob URLs and verifies blob hashes', () => {
    expect(blossomBlobUrl('https://blossom.example.com/', HASH_INDEX)).toBe(`https://blossom.example.com/${HASH_INDEX}`);
    expect(blossomBlobUrl('http://blossom.example.com', HASH_INDEX)).toBeNull();
    expect(blossomBlobUrl('https://user:pass@blossom.example.com', HASH_INDEX)).toBeNull();
    expect(blossomBlobUrl('https://blossom.example.com', 'not-a-hash')).toBeNull();
    const empty = new Uint8Array(0);
    expect(verifyNsiteBlobHash(empty, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')).toBe(true);
    expect(verifyNsiteBlobHash(empty, HASH_INDEX)).toBe(false);
  });
});

function half(): string {
  const b36 = pubkeyToBase36(PUBKEY)!;
  return `${b36}abc`;
}
