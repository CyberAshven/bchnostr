import { describe, expect, it } from 'vitest';
import { generateSecretKey, type Event } from 'nostr-tools';
import { createNsecSigner } from './nsecSigner';
import { collectNip65InboxRelays } from '../hooks/useNostrPublish';
import { buildPgn, parsePgn, validatePgn, buildChessPgnEventTemplate, describePgn } from './nip64';
import { buildPictureEventTemplate, parsePictureEvent, validatePictureEvent, pictureGalleryContent, PICTURE_KIND } from './nip68';
import { buildP2POrderTemplate, parseP2POrder, P2P_ORDER_KIND } from './nip69';
import { buildNegentropyStorage, reconcileEventSets } from './nip77';
import {
  buildSoftwareApplicationTemplate, buildSoftwareAssetTemplate, buildSoftwareReleaseTemplate,
  buildAppCurationSetTemplate, buildCertificateProofTemplate, certificateProofMessage,
  buildSoftwareRelayListTemplate, SOFTWARE_APPLICATION_KIND, SOFTWARE_ASSET_KIND,
  SOFTWARE_RELEASE_KIND, SOFTWARE_RELAY_LIST_KIND,
} from './nip82';
import { buildHighlightTemplate, parseHighlight, HIGHLIGHT_KIND, highlightSourceLabel } from './nip84';
import {
  buildTrustedAssertionTemplate, parseTrustedAssertion, buildProviderListTemplate,
  createProviderListEvent, decryptProviderListEvent, findProvider, TRUSTED_ASSERTION_KINDS,
  TRUSTED_PROVIDER_LIST_KIND,
} from './nip85';
import { buildVoiceEventTemplate, parseVoiceMessage, VOICE_ROOT_KIND, VOICE_REPLY_KIND } from './nipA0';
import { buildPaytoListTemplate, buildPaytoTag, parsePaytoTags, paytoUri, PAYTO_LIST_KIND } from './nipA3';
import { buildPublicMessageTemplate, parsePublicMessage, isPublicMessageFor, PUBLIC_MESSAGE_KIND } from './nipA4';
import { buildCodeSnippetTemplate, parseCodeSnippet, defaultSnippetExtension, CODE_SNIPPET_KIND } from './nipC0';
import {
  buildPodcastShowTemplate, parsePodcastShow, buildPodcastEpisodeTemplate, parsePodcastEpisode,
  buildAuthoredPodcastsTemplate, parseAuthoredPodcasts, buildFavoritePodcastsTemplate, parseFavoritePodcasts,
  PODCAST_SHOW_KIND, PODCAST_EPISODE_KIND, PODCAST_FAVORITES_KIND,
} from './nipF4';

const hex = (c: string) => c.repeat(64);

describe('NIP-64 chess PGN', () => {
  it('builds, parses and validates PGN with headers and result', () => {
    const pgn = buildPgn({
      headers: { Event: 'Test', White: 'Alice', Black: 'Bob', Result: '1-0' },
      moves: ['e4', 'e5', 'Nf3', 'Nc6'], result: '1-0',
    });
    expect(pgn).toContain('[Event "Test"]');
    const parsed = parsePgn(pgn);
    expect(parsed.moves).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
    expect(parsed.result).toBe('1-0');
    expect(validatePgn(pgn)).toBe(true);
    expect(describePgn(pgn)).toContain('Alice vs Bob');
    expect(buildPgn({ moves: ['e4'] }).trim().endsWith('*')).toBe(true);
    const event = buildChessPgnEventTemplate('1. e4 *', undefined, 1_700_000_000);
    expect(event.kind).toBe(64);
    expect(event.created_at).toBe(1_700_000_000);
    expect(validatePgn('not a pgn %%')).toBe(false);
  });
});

describe('NIP-68 picture events', () => {
  it('builds kind 20 with imeta tags and rejects non-picture MIME types', () => {
    const template = buildPictureEventTemplate({
      title: 'Coast', description: 'A view', images: [{ url: 'https://example.com/a.jpg', mime: 'image/jpeg', alt: 'coast', hash: hex('e') }],
      hashtags: ['bch'], contentWarning: 'bright',
    });
    expect(template.kind).toBe(PICTURE_KIND);
    expect(template.tags).toContainEqual(['title', 'Coast']);
    expect(template.tags.some((t) => t[0] === 'imeta' && t[1] === 'url https://example.com/a.jpg' && t[2] === 'm image/jpeg')).toBe(true);
    expect(parsePictureEvent(template)?.images).toHaveLength(1);
    expect(parsePictureEvent(template)?.contentWarning).toBe('bright');
    expect(validatePictureEvent(template)).toBe(true);
    expect(pictureGalleryContent(template)).toContain('A view\n\nhttps://example.com/a.jpg');
    expect(() => buildPictureEventTemplate({ description: '', images: [{ url: 'https://example.com/x.svg', mime: 'image/svg+xml' as never }] })).toThrow();
  });
});

describe('NIP-69 P2P orders', () => {
  it('builds and parses kind 38383 orders with range fiat and methods', () => {
    const template = buildP2POrderTemplate({
      orderId: 'order-1', type: 'sell', fiatCurrency: 'usd', status: 'pending', amountSats: 100000,
      fiatMin: 50, fiatMax: 100, paymentMethods: ['bank transfer', 'cash'], premiumPct: 1.5,
      source: 'https://bchnostr.com/exchange', makerName: 'Alice', platform: 'BCHNostr', layer: 'onchain',
      createdAt: 1_700_000_000,
    });
    expect(template.kind).toBe(P2P_ORDER_KIND);
    expect(template.created_at).toBe(1_700_000_000);
    expect(template.tags).toContainEqual(['fa', '50']);
    expect(template.tags).toContainEqual(['fa', '100']);
    const parsed = parseP2POrder(template);
    expect(parsed).toMatchObject({ orderId: 'order-1', type: 'sell', fiatCurrency: 'USD', amountSats: 100000, fiatMin: 50, fiatMax: 100 });
    expect(parsed?.paymentMethods).toEqual(['bank transfer', 'cash']);
  });
});


describe('NIP-77 negentropy', () => {
  it('reconciles event sets and reports local-only and remote-only ids', () => {
    const common = { id: hex('1'), created_at: 10 };
    const local = [common, { id: hex('2'), created_at: 20 }];
    const remote = [common, { id: hex('3'), created_at: 30 }];
    const result = reconcileEventSets(local, remote);
    expect(result.have).toEqual([hex('2')]);
    expect(result.need).toEqual([hex('3')]);
    expect(buildNegentropyStorage(local).size()).toBe(2);
  });
});

describe('NIP-82 software applications', () => {
  it('builds app, release, asset, curation and relay list events', () => {
    const app = buildSoftwareApplicationTemplate({
      appId: 'com.example.app', name: 'Example', platforms: ['linux-x86_64', 'wasm32'],
      description: '# Example', summary: 'Example app', icon: 'https://example.com/icon.png', license: 'MIT',
    });
    expect(app.kind).toBe(SOFTWARE_APPLICATION_KIND);
    expect(typeof app.created_at).toBe('number');
    expect(app.tags).toContainEqual(['f', 'linux-x86_64']);
    expect(app.tags).toContainEqual(['f', 'wasm32']);
    const asset = buildSoftwareAssetTemplate({
      appId: 'com.example.app', sha256: hex('a'), version: '1.0.0', mimeType: 'application/x-executable',
      platforms: ['linux-x86_64'], urls: ['https://example.com/app'], size: 123, supportedNips: ['1', '82'],
    });
    expect(asset.kind).toBe(SOFTWARE_ASSET_KIND);
    expect(typeof asset.created_at).toBe('number');
    const androidAsset = buildSoftwareAssetTemplate({
      appId: 'com.example.app', sha256: hex('a'), version: '1.0.0',
      mimeType: 'application/vnd.android.package-archive', platforms: ['android-arm64-v8a'],
      versionCode: 42, apkCertificateHashes: [hex('e')],
    });
    expect(androidAsset.tags).toContainEqual(['version_code', '42']);
    expect(androidAsset.tags).toContainEqual(['apk_certificate_hash', hex('e')]);
    expect(() => buildSoftwareAssetTemplate({
      appId: 'com.example.app', sha256: hex('a'), version: '1.0.0',
      mimeType: 'application/vnd.android.package-archive', platforms: ['android-arm64-v8a'],
      apkCertificateHashes: [hex('e')],
    })).toThrow(/version_code/);
    expect(() => buildSoftwareAssetTemplate({
      appId: 'com.example.app', sha256: hex('a'), version: '1.0.0',
      mimeType: 'application/vnd.android.package-archive', platforms: ['android-arm64-v8a'],
      versionCode: 42,
    })).toThrow(/apk_certificate_hash/);
    const release = buildSoftwareReleaseTemplate({
      appId: 'com.example.app', version: '1.0.0', platforms: ['linux-x86_64'], assetEventIds: [hex('b')], notes: 'First',
    });
    expect(release.kind).toBe(SOFTWARE_RELEASE_KIND);
    expect(release.tags).toContainEqual(['d', 'com.example.app@1.0.0']);
    const curation = buildAppCurationSetTemplate({
      identifier: 'linux', title: 'Linux', platform: 'linux-x86_64', appAddresses: [`32267:${hex('c')}:app`],
    });
    expect(curation.tags).toContainEqual(['a', `32267:${hex('c')}:app`]);
    expect(typeof curation.created_at).toBe('number');
    const proofMessage = certificateProofMessage(hex('c'), 100, 200);
    expect(proofMessage).toContain('Nostr public key');
    const proof = buildCertificateProofTemplate({ certificateHash: hex('d'), signature: 'sig', expiry: 200, createdAt: 100 });
    expect(proof.kind).toBe(30509);
    expect(proof.created_at).toBe(100);
    expect(certificateProofMessage(hex('c'), proof.created_at, 200)).toBe(proofMessage);
    const relays = buildSoftwareRelayListTemplate({ relays: [{ url: 'wss://relay.example.com', read: true }] });
    expect(relays.kind).toBe(SOFTWARE_RELAY_LIST_KIND);
    expect(relays.tags).toEqual([['r', 'wss://relay.example.com', 'read']]);
    expect(typeof relays.created_at).toBe('number');
  });
});

describe('NIP-84/85/A0/A3/A4/C0/F4 modules', () => {
  const pubkey = hex('a');
  it('NIP-84 highlights build and parse sources, authors and comments', () => {
    const template = buildHighlightTemplate({
      content: 'Important quote', source: { eventId: hex('b'), eventRelay: 'wss://relay.example.com', url: 'https://example.com/source' },
      authors: [{ pubkey, role: 'author' }], context: 'Surrounding text', comment: 'Worth reading',
      commentMentions: [{ pubkey: hex('c') }], commentUrls: ['https://example.com/comment'],
    });
    expect(template.kind).toBe(HIGHLIGHT_KIND);
    expect(template.tags).toContainEqual(['r', 'https://example.com/source', 'source']);
    expect(template.tags).toContainEqual(['comment', 'Worth reading']);
    const parsed = parseHighlight(template);
    expect(parsed?.source.eventId).toBe(hex('b'));
    expect(parsed?.authors[0]).toEqual({ pubkey, role: 'author' });
    expect(highlightSourceLabel(parsed!.source)).toBe('https://example.com/source');
  });

  it('NIP-85 assertions and provider lists work with NIP-44 private entries', async () => {
    const assertion = buildTrustedAssertionTemplate({ subjectType: 'user', subject: pubkey, values: { rank: 89, followers: '42' } });
    expect(assertion.kind).toBe(TRUSTED_ASSERTION_KINDS.user);
    expect(parseTrustedAssertion(assertion)?.values).toEqual({ rank: ['89'], followers: ['42'] });
    expect(() => buildTrustedAssertionTemplate({ subjectType: 'user', subject: pubkey, values: { rank: 101 } })).toThrow();
    const entry = { resultType: '30382:rank', pubkey: hex('d'), relay: 'wss://nip85.example.com' };
    const list = buildProviderListTemplate([entry]);
    expect(list.kind).toBe(TRUSTED_PROVIDER_LIST_KIND);
    const sk = generateSecretKey();
    const signer = createNsecSigner(sk);
    const event = await createProviderListEvent(signer, [entry], [{ ...entry, resultType: '30383:rank' }]);
    expect(event.content.length).toBeGreaterThan(0);
    const decrypted = await decryptProviderListEvent(event, signer);
    expect(decrypted.private).toHaveLength(1);
    expect(findProvider(decrypted, 30383, 'rank')?.resultType).toBe('30383:rank');
  });

  it('NIP-A0 voice messages enforce direct audio URL and NIP-22 reply tags', () => {
    const root = buildVoiceEventTemplate({ audioUrl: 'https://example.com/voice.webm', duration: 8, waveform: [0, 50, 100] });
    expect(root.kind).toBe(VOICE_ROOT_KIND);
    expect(root.tags[0]).toContain('m audio/webm');
    expect(parseVoiceMessage(root)).toMatchObject({ audioUrl: 'https://example.com/voice.webm', duration: 8, waveform: [0, 50, 100] });
    const reply = buildVoiceEventTemplate({
      audioUrl: 'https://example.com/reply.m4a',
      replyTo: { id: hex('e'), pubkey, kind: 1, rootId: hex('f'), rootPubkey: hex('d'), rootKind: 1 },
    });
    expect(reply.kind).toBe(VOICE_REPLY_KIND);
    expect(reply.tags).toContainEqual(['E', hex('f')]);
    expect(reply.tags).toContainEqual(['e', hex('e')]);
    expect(() => buildVoiceEventTemplate({
      audioUrl: 'https://example.com/reply.m4a',
      replyTo: { id: hex('e'), pubkey, rootId: hex('f') },
    })).toThrow(/root pubkey/);
    expect(() => buildVoiceEventTemplate({ audioUrl: 'https://example.com/voice.m4a', duration: 61 })).toThrow(/60/);
    expect(parseVoiceMessage({ kind: 1222, content: 'not-a-url', tags: [] })).toBeNull();
  });

  it('NIP-A3 payto targets build kind 10133 and URI schemes', () => {
    expect(buildPaytoTag('bitcoincash', 'bitcoincash:qexample')).toEqual(['payto', 'bitcoincash', 'bitcoincash:qexample']);
    const list = buildPaytoListTemplate([{ type: 'bitcoincash', address: 'bitcoincash:qexample' }, { type: 'lightning', address: 'alice@example.com' }], 10);
    expect(list.kind).toBe(PAYTO_LIST_KIND);
    expect(parsePaytoTags(list.tags)).toHaveLength(2);
    expect(paytoUri({ type: 'bitcoincash', address: 'bitcoincash:qexample' })).toBe('bitcoincash:qexample');
    expect(paytoUri({ type: 'bitcoincash', address: 'qexample' })).toBe('bitcoincash:qexample');
    expect(paytoUri({ type: 'unknowntype', address: 'abc' })).toBe('payto://unknowntype/abc');
    expect(buildPaytoListTemplate([]).tags).toEqual([]);
  });

  it('NIP-65 inbox relay collection keeps read relays and skips write-only or blocked relays', () => {
    const event = {
      id: hex('1'), pubkey: hex('2'), created_at: 1, content: '', sig: 'sig', kind: 10002,
      tags: [
        ['r', 'wss://inbox.example.com'],
        ['r', 'wss://both.example.com'],
        ['r', 'wss://read.example.com', 'read'],
        ['r', 'wss://write.example.com', 'write'],
        ['r', 'wss://relay.example.com', 'read', 'extra'],
        ['r', 'wss://192.168.1.5/dns-query', 'read'],
      ],
    } as Event;
    expect(collectNip65InboxRelays([event])).toEqual([
      'wss://inbox.example.com',
      'wss://both.example.com',
      'wss://read.example.com',
      'wss://relay.example.com',
    ]);
  });

  it('NIP-A4 public messages build kind 24 without e tags', () => {
    const template = buildPublicMessageTemplate({ content: 'Hello', recipients: [{ pubkey, relay: 'wss://relay.example.com' }], expiration: 200 });
    expect(template.kind).toBe(PUBLIC_MESSAGE_KIND);
    expect(template.tags).toEqual([['p', pubkey, 'wss://relay.example.com'], ['expiration', '200']]);
    expect(parsePublicMessage(template)?.recipients).toEqual([{ pubkey, relay: 'wss://relay.example.com' }]);
    expect(isPublicMessageFor(template, pubkey)).toBe(true);
    expect(parsePublicMessage({ kind: 24, content: 'x', tags: [['p', pubkey], ['e', hex('b')]] })).toBeNull();
  });

  it('NIP-C0 code snippets build and parse language metadata', () => {
    const template = buildCodeSnippetTemplate({
      code: 'console.log("hi")', language: 'javascript', name: 'hello.js', extension: '.js',
      description: 'Hello', runtime: 'node 22', licenses: ['MIT'], dependencies: ['none'], repositories: ['https://example.com/repo'],
    });
    expect(template.kind).toBe(CODE_SNIPPET_KIND);
    expect(parseCodeSnippet(template)).toMatchObject({ language: 'javascript', extension: 'js', licenses: ['MIT'] });
    expect(defaultSnippetExtension('python')).toBe('py');
  });

  it('NIP-F4 podcast metadata and episodes build and parse', () => {
    const show = buildPodcastShowTemplate({
      title: 'Show', description: 'About', image: 'https://example.com/img.jpg',
      websites: ['https://show.example.com'], authors: [{ pubkey, role: 'host' }],
    });
    expect(show.kind).toBe(PODCAST_SHOW_KIND);
    expect(parsePodcastShow(show)?.authors).toEqual([{ pubkey, role: 'host' }]);
    const episode = buildPodcastEpisodeTemplate({
      title: 'Ep 1', audio: [{ url: 'https://example.com/ep1.mp3', mimeType: 'audio/mpeg' }], description: 'First',
    });
    expect(episode.kind).toBe(PODCAST_EPISODE_KIND);
    expect(parsePodcastEpisode(episode)?.audio[0]).toEqual({ url: 'https://example.com/ep1.mp3', mimeType: 'audio/mpeg' });
    expect(parseAuthoredPodcasts(buildAuthoredPodcastsTemplate([pubkey]).tags)).toEqual([pubkey]);
    const favorites = buildFavoritePodcastsTemplate([pubkey, pubkey]);
    expect(favorites.kind).toBe(PODCAST_FAVORITES_KIND);
    expect(parseFavoritePodcasts(favorites.tags)).toEqual([pubkey]);
  });

});
