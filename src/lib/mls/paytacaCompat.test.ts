import { describe, it, expect } from 'vitest';
import {
  acceptAll,
  clientStateDecoder,
  createGroup,
  decode,
  defaultLifetime,
  encode,
  generateKeyPackageWithKey,
  joinGroup,
  makeCustomExtension,
  mlsMessageDecoder,
  mlsMessageEncoder,
  privateKeyPackageEncoder,
  processMessage,
  protocolVersions,
  wireformats,
} from 'ts-mls';
import { finalizeEvent, getEventHash, getPublicKey, type UnsignedEvent } from 'nostr-tools';
import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { getConversationKey, decrypt as nip44Decrypt } from 'nostr-tools/nip44';
import {
  buildKind445,
  buildKind445Nip44Exporter,
  buildPaytacaMlsEvent,
  commitAddMember,
  createMlsGroup,
  keyPackageEventsFilter,
  keyPackageRelayUrls,
  MLS_KEY_PACKAGE_QUERY_LIMIT,
  PAYTACA_ENVELOPE_GROUP_LIMIT,
  PAYTACA_ENVELOPE_INBOX_LIMIT,
  PAYTACA_KEY_PACKAGE_QUERY_LIMIT,
  paytacaEnvelopeGroupFilter,
  paytacaEnvelopeInboxFilter,
  paytacaKeyPackageFilter,
  decodeMlsBytes,
  decodeMlsEventContent,
  decryptKind445Content,
  encodeMlsBytes,
  encryptMlsMessage,
  ensureMlsCrypto,
  eventTagsWithinLimits,
  generateMlsKeyPackage,
  groupMessagePayload,
  handlePaytacaEnvelope,
  innerKind9,
  joinMlsGroupFromWelcome,
  keyPackageEventSignedBy,
  keyPackageFromEvent,
  KIND_PAYTACA_ENVELOPE,
  MLS_KIND_APP,
  MLS_KIND_COMMIT,
  MLS_KIND_WELCOME,
  loadMlsGroups,
  mlsContext,
  nostrExporterKey,
  parseApplicationPayload,
  PAYTACA_MLS_KEY_PACKAGE_D,
} from './engine';
import { decodeNostrGroupData } from './groupData';
import {
  ACCOUNT_IDENTITY_PROOF_EXT,
  decodeAccountIdentityProof,
  verifyLeafAccountIdentityProof,
} from './identityProof';
import { step4InteropFixture as fixture } from './step4Interop.fixture';
import { defaultCredentialTypes, type Credential, type CustomExtension, type LeafNode } from 'ts-mls';

function u16(n: number): Uint8Array {
  return new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
}
function opaque16(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + bytes.length);
  out.set(u16(bytes.length), 0);
  out.set(bytes, 2);
  return out;
}
function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function persistKeyPackage(pubkey: string, kp: Awaited<ReturnType<typeof generateMlsKeyPackage>>): void {
  const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  localStorage.setItem(`bchnostr:mls:kp:${pubkey}`, JSON.stringify({
    publicB64: toB64(encode(mlsMessageEncoder, {
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: kp.publicPackage,
    })),
    privateB64: toB64(encode(privateKeyPackageEncoder, kp.privatePackage)),
  }));
}

describe('Paytaca legacy MLS envelope (kind 30078)', () => {
  it('builds Paytaca envelope fields with p tags and unique d tags, and decodes inner kinds 30117/30118/30119', async () => {
    const kp = await generateMlsKeyPackage('aa'.repeat(32));
    const msg = {
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: kp.publicPackage,
    } as const;
    const mlsGroupId = 'bb'.repeat(32);
    const roomId = 'room-123';
    const members = ['cc'.repeat(32), 'dd'.repeat(32), 'CC'.repeat(32)];
    const seenD = new Set<string>();
    for (const kind of [MLS_KIND_APP, MLS_KIND_COMMIT, MLS_KIND_WELCOME]) {
      const evt = buildPaytacaMlsEvent(msg, kind, mlsGroupId, roomId, members);
      expect(evt.kind).toBe(KIND_PAYTACA_ENVELOPE);
      const d = evt.tags[0];
      expect(d?.[0]).toBe('d');
      expect(d?.[1]).toMatch(new RegExp(`^paytaca:mls-msg:${kind}:${mlsGroupId}:[0-9a-f-]{36}$`));
      expect(seenD.has(d?.[1] ?? '')).toBe(false);
      seenD.add(d?.[1] ?? '');
      expect(evt.tags.slice(1)).toEqual([
        ['h', mlsGroupId],
        ['r', roomId],
        ['k', String(kind)],
        ['p', 'cc'.repeat(32)],
        ['p', 'dd'.repeat(32)],
      ]);
      const json = JSON.parse(evt.content) as {
        name: string;
        data: { mlsKind: number; mlsMessage: string };
      };
      expect(json.name).toBe('Paytaca MLS');
      expect(json.data.mlsKind).toBe(kind);
      const decoded = decodeMlsEventContent(evt.content);
      expect(decoded.kind).toBe(kind);
      expect(decoded.bytes).toEqual(encodeMlsBytes(msg));
    }
  });

  it('rejects malformed and oversized Paytaca envelope content without throwing', () => {
    expect(decodeMlsEventContent('x'.repeat(300 * 1024))).toEqual({ kind: null, bytes: null });
    expect(decodeMlsEventContent('{"data":{"mlsMessage":"***not-base64***"}}')).toEqual({
      kind: null,
      bytes: null,
    });
    expect(decodeMlsEventContent('not json')).toEqual({ kind: null, bytes: null });
    expect(keyPackageFromEvent({ tags: [], content: 'not json or hex' })).toBeNull();
  });

  it('reads OPTN relay and Paytaca relays tags from kind 10051', () => {
    expect(keyPackageRelayUrls([
      ['relay', 'wss://a.example'],
      ['relays', 'wss://b.example'],
      ['relays', 'wss://c.example'],
      ['relay', 'wss://a.example'],
      ['client', 'BCHNostr'],
    ])).toEqual(['wss://a.example', 'wss://b.example', 'wss://c.example']);
  });

  it('caps key package parsing and pins query limits for worst-case input', async () => {
    expect(keyPackageFromEvent({ tags: [], content: 'x'.repeat(200 * 1024) })).toBeNull();
    expect(keyPackageFromEvent({
      tags: Array.from({ length: 200 }, () => ['p', 'a'.repeat(64)]),
      content: 'ab'.repeat(16),
    })).toBeNull();
    expect(eventTagsWithinLimits([['p', 'x'.repeat(2048)]])).toBe(true);
    expect(eventTagsWithinLimits([['p', 'x'.repeat(2049)]])).toBe(false);
    expect(eventTagsWithinLimits(Array.from({ length: 200 }, () => ['p', 'a'.repeat(2048)]))).toBe(false);
    expect(keyPackageFromEvent({
      tags: [['d', PAYTACA_MLS_KEY_PACKAGE_D], ['p', 'x'.repeat(5000)]],
      content: fixture.paytaca.key_package_event.content,
    })).toBeNull();

    const pk = 'cd'.repeat(32);
    expect(keyPackageEventsFilter(pk)).toEqual({
      kinds: [30443, 443],
      authors: [pk],
      limit: MLS_KEY_PACKAGE_QUERY_LIMIT,
    });
    expect(paytacaKeyPackageFilter(pk)).toEqual({
      kinds: [KIND_PAYTACA_ENVELOPE],
      authors: [pk],
      '#d': [PAYTACA_MLS_KEY_PACKAGE_D, 'paytaca:mls-kp'],
      limit: PAYTACA_KEY_PACKAGE_QUERY_LIMIT,
    });
    expect(paytacaEnvelopeInboxFilter(pk)).toEqual({
      kinds: [KIND_PAYTACA_ENVELOPE],
      '#p': [pk],
      limit: PAYTACA_ENVELOPE_INBOX_LIMIT,
    });
    expect(paytacaEnvelopeGroupFilter(['cc'.repeat(32)])).toEqual({
      kinds: [KIND_PAYTACA_ENVELOPE],
      '#h': ['cc'.repeat(32)],
      limit: PAYTACA_ENVELOPE_GROUP_LIMIT,
    });
  });

  it('regenerates stored key packages, archives the old key, forces republish and joins pending welcomes', async () => {
    const pk = 'ef'.repeat(32);
    const { impl } = await ensureMlsCrypto();
    const sigPrivateKey = new Uint8Array(32).fill(0x44);
    const oldBundle = await generateKeyPackageWithKey({
      credential: {
        credentialType: defaultCredentialTypes.basic,
        identity: hexToBytes(pk),
      },
      capabilities: {
        versions: [protocolVersions.mls10],
        ciphersuites: [1],
        extensions: [6, 0xf2ee, 10],
        proposals: [8, 10],
        credentials: [defaultCredentialTypes.basic],
      },
      lifetime: defaultLifetime(),
      extensions: [],
      signatureKeyPair: { signKey: sigPrivateKey, publicKey: ed25519.getPublicKey(sigPrivateKey) },
      cipherSuite: impl,
    });
    expect(oldBundle.publicPackage.leafNode.capabilities.proposals).not.toContain(2);
    const storedKey = `bchnostr:mls:kp:${pk}`;
    const oldEntry = {
      publicB64: btoa(String.fromCharCode(...encode(mlsMessageEncoder, {
        version: protocolVersions.mls10,
        wireformat: wireformats.mls_key_package,
        keyPackage: oldBundle.publicPackage,
      }))),
      privateB64: btoa(String.fromCharCode(...encode(privateKeyPackageEncoder, oldBundle.privatePackage))),
    };
    localStorage.setItem(storedKey, JSON.stringify(oldEntry));
    localStorage.setItem(`bchnostr:mls:kp-published:${pk}`, String(Math.floor(Date.now() / 1000)));
    await createMlsGroup(pk, 'migration test');
    const stored = JSON.parse(localStorage.getItem(storedKey) || '{}') as { publicB64?: string };
    expect(stored.publicB64).toBeTruthy();
    const decoded = decode(
      mlsMessageDecoder,
      Uint8Array.from(atob(stored.publicB64!), (ch) => ch.charCodeAt(0)),
    ) as {
      keyPackage?: { leafNode: { capabilities: { proposals: number[] } } };
    } | null;
    expect(decoded?.keyPackage?.leafNode.capabilities.proposals).toContain(2);
    expect(localStorage.getItem(`bchnostr:mls:kp-published:${pk}`)).toBeNull();
    const archive = JSON.parse(localStorage.getItem(`bchnostr:mls:kp-archive:${pk}`) || '[]') as Array<{
      publicB64?: string;
    }>;
    expect(archive).toHaveLength(1);
    expect(archive[0]?.publicB64).toBe(oldEntry.publicB64);

    // A welcome encrypted to the previously published key package still opens.
    const owner = '12'.repeat(32);
    const ownerKp = await generateMlsKeyPackage(owner);
    const ownerState = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(0x42),
      keyPackage: ownerKp.publicPackage,
      privateKeyPackage: ownerKp.privatePackage,
    });
    const step = await commitAddMember(ownerState, oldBundle.publicPackage);
    const joined = await joinMlsGroupFromWelcome(pk, encodeMlsBytes(step.welcome!));
    expect(joined.mlsGroupIdHex).toBe('42'.repeat(32));
  });

  it('parses Paytaca and OPTN key package envelope content shapes', async () => {
    const kp = await generateMlsKeyPackage('ac'.repeat(32));
    const wrapped = {
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: kp.publicPackage,
    } as const;
    const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    const encoded = b64(encode(mlsMessageEncoder, wrapped));

    const optnShape = keyPackageFromEvent({
      tags: [['d', PAYTACA_MLS_KEY_PACKAGE_D]],
      content: JSON.stringify({ name: 'Paytaca MLS', data: { mlsMessage: encoded } }),
    });
    expect(optnShape?.leafNode.signaturePublicKey).toEqual(kp.publicPackage.leafNode.signaturePublicKey);
    expect(optnShape?.leafNode.credential).toEqual(kp.publicPackage.leafNode.credential);

    const paytacaShape = keyPackageFromEvent({
      tags: [['d', 'paytaca:mls-kp']],
      content: JSON.stringify({ name: 'Paytaca MLS KeyPackage', data: { mlsKeyPackage: encoded } }),
    });
    expect(paytacaShape?.leafNode.signaturePublicKey).toEqual(kp.publicPackage.leafNode.signaturePublicKey);
  });
});

describe('Paytaca group metadata and NIP-44 exporter kind 445', () => {
  it('decodes both OPTN raw-byte and Paytaca text admin pubkeys in 0xF2EE', () => {
    const admin = 'ab'.repeat(32);
    const groupId = new Uint8Array(32).fill(7);
    const text = new TextEncoder().encode(admin);
    const bytes = concat([
      u16(2),
      groupId,
      opaque16(new TextEncoder().encode('crew')),
      opaque16(new Uint8Array(0)),
      u16(1),
      opaque16(text),
      u16(1),
      opaque16(new TextEncoder().encode('wss://relay.example')),
    ]);
    const decoded = decodeNostrGroupData(bytes);
    expect(decoded?.adminPubKeys).toEqual([admin]);
    expect(decoded?.nostrGroupId).toEqual(groupId);
    expect(decoded?.relays).toEqual(['wss://relay.example']);
  });

  it('kind 445 with NIP-44 exporter opens with the Paytaca algorithm and our decoder', async () => {
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage('a2'.repeat(32));
    const bKp = await generateMlsKeyPackage('b2'.repeat(32));
    const aState = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(9),
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
    });
    const added = await commitAddMember(aState, bKp.publicPackage);
    const bState = await joinGroup({
      context: mlsContext(impl),
      welcome: added.welcome!.welcome,
      keyPackage: bKp.publicPackage,
      privateKeys: bKp.privatePackage,
    });
    const sent = await encryptMlsMessage(
      added.newState,
      JSON.stringify(innerKind9('a2'.repeat(32), 'paytaca exporter message')),
    );
    const h = 'cd'.repeat(32);
    const evt = await buildKind445Nip44Exporter(sent.newState, sent.message, h);
    expect(evt.kind).toBe(445);
    expect(evt.pubkey).not.toBe('a2'.repeat(32));
    expect(evt.tags).toEqual([['h', h]]);

    // Paytaca's decryptMlsMessageWithExporter: conversation key from the nostr exporter secret.
    const exporter = await nostrExporterKey(sent.newState);
    const conversationKey = getConversationKey(exporter, getPublicKey(exporter));
    const plaintextHex = nip44Decrypt(evt.content, conversationKey);
    const mlsMsg = decodeMlsBytes(hexToBytes(plaintextHex));
    expect(mlsMsg).not.toBeNull();
    const processed = await processMessage({
      context: mlsContext(impl),
      state: bState,
      message: mlsMsg! as unknown as Parameters<typeof processMessage>[0]['message'],
      callback: acceptAll,
    });
    expect(processed.kind).toBe('applicationMessage');
    if (processed.kind === 'applicationMessage') {
      expect(parseApplicationPayload(processed.message).text).toBe('paytaca exporter message');
    }

    // Our decoder accepts both Paytaca exporter and Marmot AEAD events.
    expect(await decryptKind445Content(bState, evt.content)).not.toBeNull();
    const aead = await buildKind445(sent.newState, sent.message, h);
    expect(aead.tags).toEqual([['h', h]]);
    expect(await decryptKind445Content(bState, aead.content)).not.toBeNull();
  });

  it('inner kind 9 payload carries the NIP-01 id while old payloads still parse', () => {
    const pubkey = 'ab'.repeat(32);
    const payload = innerKind9(pubkey, 'hello', 1700000000);
    expect(payload.id).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.id).toBe(getEventHash(payload as UnsignedEvent));
    expect(parseApplicationPayload(new TextEncoder().encode(JSON.stringify(payload))).text).toBe('hello');

    const oldPayload = { kind: 9, pubkey, created_at: 1700000000, content: 'old', tags: [] };
    expect(parseApplicationPayload(new TextEncoder().encode(JSON.stringify(oldPayload))).text).toBe('old');
    expect(parseApplicationPayload(new TextEncoder().encode('plain UTF-8 from Paytaca')).text)
      .toBe('plain UTF-8 from Paytaca');
  });
});

describe('Paytaca legacy welcome replay and application plaintext', () => {
  it('does not flip an existing private group when a legacy kind 30078 welcome is replayed', async () => {
    const { impl } = await ensureMlsCrypto();
    const ownerSk = new Uint8Array(32).fill(0x12);
    const ownerPk = getPublicKey(ownerSk);
    const joinerPk = '34'.repeat(32);
    const ownerKp = await generateMlsKeyPackage(ownerPk);
    const joinerKp = await generateMlsKeyPackage(joinerPk);
    persistKeyPackage(joinerPk, joinerKp);
    const groupId = new Uint8Array(32).fill(0x71);
    const ownerState = await createGroup({
      context: mlsContext(impl),
      groupId,
      keyPackage: ownerKp.publicPackage,
      privateKeyPackage: ownerKp.privatePackage,
    });
    const step = await commitAddMember(ownerState, joinerKp.publicPackage);
    const welcomeBytes = encodeMlsBytes(step.welcome!);
    const joined = await joinMlsGroupFromWelcome(joinerPk, welcomeBytes);
    expect(joined.visibility).toBe('private');
    const originalRoomId = joined.roomId;

    const legacy = buildPaytacaMlsEvent(
      step.welcome!,
      MLS_KIND_WELCOME,
      '71'.repeat(32),
      'attacker-room',
      [ownerPk, joinerPk],
    );
    const replay = finalizeEvent(legacy, ownerSk);
    await handlePaytacaEnvelope(joinerPk, replay);
    const groups = await loadMlsGroups(joinerPk);
    const record = groups.find((g) => g.mlsGroupIdHex === '71'.repeat(32));
    expect(groups).toHaveLength(1);
    expect(record?.visibility).toBe('private');
    expect(record?.wire).toBe('nip-ee');
    expect(record?.paytacaDual).toBe(false);
    expect(record?.preferNip44Exporter).toBe(false);
    expect(record?.roomId).toBe(originalRoomId);
  });

  it('marks a brand new legacy kind 30078 welcome group as open Paytaca dual', async () => {
    const { impl } = await ensureMlsCrypto();
    const ownerSk = new Uint8Array(32).fill(0x21);
    const ownerPk = getPublicKey(ownerSk);
    const joinerPk = '43'.repeat(32);
    const ownerKp = await generateMlsKeyPackage(ownerPk);
    const joinerKp = await generateMlsKeyPackage(joinerPk);
    persistKeyPackage(joinerPk, joinerKp);
    const groupId = new Uint8Array(32).fill(0x72);
    const ownerState = await createGroup({
      context: mlsContext(impl),
      groupId,
      keyPackage: ownerKp.publicPackage,
      privateKeyPackage: ownerKp.privatePackage,
    });
    const step = await commitAddMember(ownerState, joinerKp.publicPackage);
    const legacy = buildPaytacaMlsEvent(
      step.welcome!,
      MLS_KIND_WELCOME,
      '72'.repeat(32),
      'legacy-room',
      [ownerPk, joinerPk],
    );
    const evt = finalizeEvent(legacy, ownerSk);
    const result = await handlePaytacaEnvelope(joinerPk, evt);
    expect(result.joined?.visibility).toBe('open');
    expect(result.joined?.wire).toBe('paytaca');
    expect(result.joined?.paytacaDual).toBe(true);
    expect(result.joined?.preferNip44Exporter).toBe(true);
    expect(result.joined?.roomId).toBe('legacy-room');
  });

  it('rejects a Welcome whose peer leaf carries an invalid 0xF2F1 proof', async () => {
    const { impl } = await ensureMlsCrypto();
    const ownerPk = 'aa'.repeat(32);
    const ownerKp = await generateMlsKeyPackage(ownerPk);
    const ownerState = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(0x74),
      keyPackage: ownerKp.publicPackage,
      privateKeyPackage: ownerKp.privatePackage,
    });
    const badPk = 'bb'.repeat(32);
    const sigPrivateKey = new Uint8Array(32).fill(0x55);
    const proofData = hexToBytes(fixture.optn.proof.extension_data_hex);
    const badProof = new Uint8Array(proofData);
    badProof[badProof.length - 1] ^= 0xff;
    const badKp = await generateKeyPackageWithKey({
      credential: {
        credentialType: defaultCredentialTypes.basic,
        identity: hexToBytes(badPk),
      },
      capabilities: {
        versions: [protocolVersions.mls10],
        ciphersuites: [1],
        extensions: [0xf2ee, ACCOUNT_IDENTITY_PROOF_EXT],
        proposals: [2, 8, 10],
        credentials: [defaultCredentialTypes.basic],
      },
      lifetime: defaultLifetime(),
      extensions: [],
      leafNodeExtensions: [
        makeCustomExtension({ extensionType: ACCOUNT_IDENTITY_PROOF_EXT, extensionData: badProof }),
      ],
      signatureKeyPair: { signKey: sigPrivateKey, publicKey: ed25519.getPublicKey(sigPrivateKey) },
      cipherSuite: impl,
    });
    const withBadPeer = await commitAddMember(ownerState, badKp.publicPackage);
    const goodPk = 'cc'.repeat(32);
    const goodKp = await generateMlsKeyPackage(goodPk);
    persistKeyPackage(goodPk, goodKp);
    const second = await commitAddMember(withBadPeer.newState, goodKp.publicPackage);
    await expect(
      joinMlsGroupFromWelcome(goodPk, encodeMlsBytes(second.welcome!)),
    ).rejects.toThrow(/identity proof/i);
  });

  it('sends raw text for Paytaca groups and JSON kind 9 for native groups', async () => {
    const pubkey = 'ab'.repeat(32);
    const nativeRecord = { preferNip44Exporter: false, paytacaDual: false, wire: 'nip-ee' as const };
    const nativePayload = groupMessagePayload(nativeRecord, null, pubkey, 'hello', 1700000000);
    expect(parseApplicationPayload(new TextEncoder().encode(nativePayload)).text).toBe('hello');
    expect(JSON.parse(nativePayload).kind).toBe(9);

    for (const record of [
      { ...nativeRecord, preferNip44Exporter: true },
      { ...nativeRecord, paytacaDual: true },
      { ...nativeRecord, wire: 'paytaca' as const },
    ]) {
      expect(groupMessagePayload(record, null, pubkey, 'hello', 1700000000)).toBe('hello');
    }

    const { impl } = await ensureMlsCrypto();
    const paytacaKp = keyPackageFromEvent({
      tags: fixture.paytaca.key_package_event.tags,
      content: fixture.paytaca.key_package_event.content,
    });
    const owner = 'cd'.repeat(32);
    const ownerKp = await generateMlsKeyPackage(owner);
    const state = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(0x73),
      keyPackage: ownerKp.publicPackage,
      privateKeyPackage: ownerKp.privatePackage,
    });
    const step = await commitAddMember(state, paytacaKp!);
    expect(groupMessagePayload(nativeRecord, step.newState, owner, 'mixed', 1700000000)).toBe('mixed');
  });
});

describe('Paytaca key package group compatibility', () => {
  it('adds a real Paytaca key package to a group created by createMlsGroup', async () => {
    const owner = 'ab'.repeat(32);
    const group = await createMlsGroup(owner, 'mixed group');
    const paytacaKp = keyPackageFromEvent({
      tags: fixture.paytaca.key_package_event.tags,
      content: fixture.paytaca.key_package_event.content,
    });
    expect(paytacaKp).not.toBeNull();
    expect(paytacaKp!.leafNode.capabilities.extensions).not.toContain(6);
    const stored = localStorage.getItem(`bchnostr:mls:state:${owner}:${group.nostrGroupIdHex}`);
    expect(stored).toBeTruthy();
    const state = decode(
      clientStateDecoder,
      Uint8Array.from(atob(stored!), (ch) => ch.charCodeAt(0)),
    );
    expect(state).not.toBeNull();
    const step = await commitAddMember(state!, paytacaKp!);
    expect(step.welcome).toBeDefined();
    const contextTypes = (state!.groupContext.extensions as unknown as { extensionType: number }[])
      .map((e) => e.extensionType);
    expect(contextTypes).toContain(0xf2ee);
    expect(contextTypes).not.toContain(6);
  });

  it('our key package and a real Paytaca key package satisfy a Paytaca-style required capabilities group', async () => {
    const { impl } = await ensureMlsCrypto();
    const paytacaKp = keyPackageFromEvent({
      tags: fixture.paytaca.key_package_event.tags,
      content: fixture.paytaca.key_package_event.content,
    });
    const owner = 'cd'.repeat(32);
    const ourKp = await generateMlsKeyPackage(owner);
    expect(ourKp.publicPackage.leafNode.capabilities.extensions).toContain(0xf2ee);
    expect(ourKp.publicPackage.leafNode.capabilities.proposals).toContain(2);
    const state = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(0x5a),
      keyPackage: ourKp.publicPackage,
      privateKeyPackage: ourKp.privatePackage,
      extensions: [
        {
          extensionType: 3,
          extensionData: {
            extensionTypes: [0xf2ee],
            proposalTypes: [2],
            credentialTypes: [],
          },
        },
      ],
    });
    const step = await commitAddMember(state, paytacaKp!);
    expect(step.welcome).toBeDefined();
    expect(ourKp.publicPackage.leafNode.capabilities.proposals).toContain(2);
  });
});

describe('Step 4 interop fixtures from actual OPTN and Paytaca code', () => {
  function bytesToB64(bytes: Uint8Array): string {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  it('opens the actual OPTN and Paytaca legacy kind 30078 envelopes', () => {
    for (const side of [fixture.optn, fixture.paytaca]) {
      const decoded = decodeMlsEventContent(side.envelope.content);
      expect(decoded.kind).toBe(MLS_KIND_APP);
      expect(decoded.bytes).not.toBeNull();
      expect(bytesToB64(decoded.bytes!)).toBe(side.envelope_mls_message_b64);
      expect(decodeMlsBytes(decoded.bytes!)).not.toBeNull();
      expect(side.envelope.kind).toBe(KIND_PAYTACA_ENVELOPE);
    }
    expect(fixture.optn.envelope.tags).toEqual(
      expect.arrayContaining([
        ['h', 'cc'.repeat(32)],
        ['r', 'room-step4-test'],
        ['k', String(MLS_KIND_APP)],
      ]),
    );
    expect(fixture.paytaca.envelope.tags.some((tag) => tag[0] === 'p')).toBe(true);
  });

  it('accepts event-signed real Paytaca legacy and OPTN key packages', () => {
    const paytacaSig = hexToBytes(fixture.paytaca.key_package_leaf_signature_hex);
    expect(keyPackageEventSignedBy(
      fixture.paytaca.key_package_event,
      fixture.paytaca.pubkey_hex,
      paytacaSig,
    )).toBe(true);
    expect(keyPackageEventSignedBy(
      fixture.paytaca.key_package_event,
      fixture.optn.pubkey_hex,
      paytacaSig,
    )).toBe(false);
    const optnSig = hexToBytes(fixture.optn.proof.mls_signature_public_key_hex);
    expect(keyPackageEventSignedBy(
      fixture.optn.key_package_event,
      fixture.optn.pubkey_hex,
      optnSig,
    )).toBe(true);
  });

  it('parses actual Paytaca and OPTN key package events', () => {
    const paytacaKp = keyPackageFromEvent({
      tags: fixture.paytaca.key_package_event.tags,
      content: fixture.paytaca.key_package_event.content,
    });
    expect(paytacaKp).not.toBeNull();
    const sigHex = Array.from(paytacaKp!.leafNode.signaturePublicKey)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(sigHex).toBe(fixture.paytaca.key_package_leaf_signature_hex);
    const credentialText = new TextDecoder().decode(
      (paytacaKp!.leafNode.credential as { identity: Uint8Array }).identity,
    );
    expect(credentialText).toBe(fixture.paytaca.key_package_credential_text);
    expect(credentialText).toBe(fixture.paytaca.pubkey_hex);

    const optnKp = keyPackageFromEvent({
      tags: fixture.optn.key_package_event.tags,
      content: fixture.optn.key_package_event.content,
    });
    expect(optnKp).not.toBeNull();
    expect(() => verifyLeafAccountIdentityProof(optnKp!.leafNode, 1)).not.toThrow();
  });

  it('verifies the actual OPTN 0xF2F1 proof extension', () => {
    const extensionData = hexToBytes(fixture.optn.proof.extension_data_hex);
    const proof = decodeAccountIdentityProof(extensionData);
    expect(proof.request.ciphersuite).toBe(1);
    expect(proof.request.signatureScheme).toBe(0x0807);
    const extension = {
      extensionType: ACCOUNT_IDENTITY_PROOF_EXT,
      extensionData,
    } as unknown as CustomExtension;
    const credential: Credential = {
      credentialType: defaultCredentialTypes.basic,
      identity: hexToBytes(fixture.optn.pubkey_hex),
    };
    const leaf = {
      leafNodeSource: 'key_package',
      hpkePublicKey: new Uint8Array(32),
      signaturePublicKey: hexToBytes(fixture.optn.proof.mls_signature_public_key_hex),
      extensions: [extension],
      credential,
      capabilities: {
        versions: [],
        ciphersuites: [],
        extensions: [],
        proposals: [],
        credentials: [],
      },
      lifetime: { notBefore: 0n, notAfter: 0n },
      signature: new Uint8Array(64),
    } as unknown as LeafNode;
    expect(() => verifyLeafAccountIdentityProof(leaf, 1)).not.toThrow();
    const tamperedData = new Uint8Array(extensionData);
    tamperedData[tamperedData.length - 1] ^= 0xff;
    const tampered = {
      ...leaf,
      extensions: [{ ...extension, extensionData: tamperedData }],
    } as unknown as LeafNode;
    expect(() => verifyLeafAccountIdentityProof(tampered, 1)).toThrow(/proof signature/i);
  });
});
