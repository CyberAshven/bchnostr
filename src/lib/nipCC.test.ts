import { describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey, type Event } from 'nostr-tools';
import {
  buildFoundLogTemplate,
  buildGeocacheCommentLogTemplate,
  buildGeocacheCurationTemplate,
  buildGeocacheListingTemplate,
  buildGeocacheVerificationTemplate,
  decodeGeohashCenter,
  encodeGeohash,
  geocacheNaddr,
  parseCommentLog,
  parseFoundLog,
  parseGeocacheCuration,
  parseGeocacheListing,
  signGeocacheVerification,
  validateEmbeddedVerification,
  validateGeocacheListingInput,
} from './nipCC';

const OWNER = 'a'.repeat(64);
const FINDER = 'b'.repeat(64);
const VERIFY_SK = generateSecretKey();
const VERIFY_PK = getPublicKey(VERIFY_SK);

function cacheEvent() {
  return buildGeocacheListingTemplate({
    dTag: 'first-treasure',
    name: 'First Treasure',
    geohash: 'u4xsu6ryb',
    difficulty: 2,
    terrain: 3,
    size: 'small',
    hint: 'Under the bench',
    description: 'A test cache',
    verification: VERIFY_PK,
    images: ['https://example.com/cache.jpg'],
    relays: ['wss://relay.example.com'],
    createdAt: 100,
  });
}

describe('NIP-CC geocaching events', () => {
  it('encodes and decodes geohashes', () => {
    const hash = encodeGeohash(59.9139, 10.7522, 9);
    expect(hash).toMatch(/^[0-9bcdefghjkmnpqrstuvwxyz]{9}$/);
    const center = decodeGeohashCenter(hash);
    expect(center?.latitude).toBeCloseTo(59.9139, 3);
    expect(center?.longitude).toBeCloseTo(10.7522, 3);
    expect(() => encodeGeohash(100, 0)).toThrow(/Latitude/);
    expect(decodeGeohashCenter('bad!')).toBeNull();
  });

  it('builds and parses kind 37516 listings with validation', () => {
    const template = cacheEvent();
    expect(template.kind).toBe(37516);
    expect(template.tags.filter((t) => t[0] === 'g')).toHaveLength(7);
    expect(template.tags).toContainEqual(['alt', 'Geocache: First Treasure (D2/T3, small)']);
    const event = { ...template, pubkey: OWNER, id: 'x' };
    const parsed = parseGeocacheListing(event);
    expect(parsed).toMatchObject({
      dTag: 'first-treasure',
      name: 'First Treasure',
      bestGeohash: 'u4xsu6ryb',
      difficulty: 2,
      terrain: 3,
      size: 'small',
      hint: 'Under the bench',
      verification: VERIFY_PK,
      coordinate: `37516:${OWNER}:first-treasure`,
    });
    expect(() => buildGeocacheListingTemplate({ ...cacheInput(), geohash: 'u4xsu6r' })).toThrow(/at least 8/);
    expect(() => buildGeocacheListingTemplate({ ...cacheInput(), size: 'micro', geohash: 'u4xsu6ry' })).toThrow(/at least 9/);
    expect(() => buildGeocacheListingTemplate({ ...cacheInput(), modifiers: ['first-to-find'], verification: undefined })).toThrow(/verification/i);
    expect(validateGeocacheListingInput({ ...cacheInput(), difficulty: 6 })).toContain('Difficulty must be an integer from 1 to 5');
  });

  it('validates embedded kind 7517 finds and builds found and comment logs', () => {
    const listing = cacheEvent();
    const cache = parseGeocacheListing({ ...listing, pubkey: OWNER })!;
    const verification = signGeocacheVerification(VERIFY_SK, { finderPubkey: FINDER, cache, createdAt: 200 });
    expect(verification.kind).toBe(7517);
    expect(validateEmbeddedVerification(verification, cache, FINDER)).toBe(true);
    expect(validateEmbeddedVerification(verification, cache, OWNER)).toBe(false);
    const wrongSigner = signGeocacheVerification(generateSecretKey(), { finderPubkey: FINDER, cache });
    expect(validateEmbeddedVerification(wrongSigner, cache, FINDER)).toBe(false);

    const found = buildFoundLogTemplate({
      cache,
      finderPubkey: FINDER,
      content: 'Found it!',
      verificationEvent: verification,
      createdAt: 201,
    });
    expect(found.kind).toBe(7516);
    expect(found.tags).toContainEqual(['a', cache.coordinate]);
    const parsedFound = parseFoundLog({ ...found, id: 'e'.repeat(64), pubkey: FINDER });
    expect(parsedFound).toMatchObject({ content: 'Found it!', verified: true, cacheCoordinate: cache.coordinate });
    expect(() => buildFoundLogTemplate({ cache, finderPubkey: FINDER, verificationEvent: wrongSigner })).toThrow(/Verification/);

    const comment = buildGeocacheCommentLogTemplate({ cache, content: 'Muggles around', logType: 'dnf', createdAt: 202 });
    expect(comment.kind).toBe(1111);
    expect(comment.tags).toContainEqual(['A', cache.coordinate]);
    expect(comment.tags).toContainEqual(['t', 'dnf']);
    expect(parseCommentLog({ ...comment, id: 'f'.repeat(64), pubkey: FINDER })).toMatchObject({ logType: 'dnf', content: 'Muggles around' });
  });

  it('builds and parses curation lists and verification templates', () => {
    const coord = `37516:${OWNER}:first-treasure`;
    const curation = buildGeocacheCurationTemplate({
      dTag: 'trail-1',
      title: 'City Trail',
      description: 'Three caches',
      geohash: 'u4xsu6ryb',
      theme: 'adventure',
      mapStyle: 'adventure',
      cacheCoordinates: [coord, coord, 'bad-coordinate'],
      createdAt: 300,
    });
    expect(curation.kind).toBe(37517);
    expect(curation.tags.filter((t) => t[0] === 'a')).toEqual([['a', coord]]);
    expect(parseGeocacheCuration({ ...curation, pubkey: OWNER })).toMatchObject({
      dTag: 'trail-1',
      title: 'City Trail',
      cacheCoordinates: [coord],
      theme: 'adventure',
    });
    const naddr = geocacheNaddr({ pubkey: OWNER, dTag: 'first-treasure', relays: [] });
    const template = buildGeocacheVerificationTemplate({ finderPubkey: FINDER, cache: { pubkey: OWNER, dTag: 'first-treasure', relays: [] }, createdAt: 400 });
    expect(template.tags).toEqual([['a', `${FINDER}:${naddr}`]]);
    expect(template.content).toContain('npub1');
    const signed = signGeocacheVerification(VERIFY_SK, { finderPubkey: FINDER, cache: { pubkey: OWNER, dTag: 'first-treasure', relays: [] } });
    expect((signed as Event).kind).toBe(7517);
  });
});

function cacheInput() {
  return {
    dTag: 'first-treasure',
    name: 'First Treasure',
    geohash: 'u4xsu6ryb',
    difficulty: 2,
    terrain: 3,
    size: 'small' as const,
    verification: VERIFY_PK,
  };
}
