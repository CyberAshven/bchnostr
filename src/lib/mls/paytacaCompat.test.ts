import { describe, it, expect } from 'vitest';
import {
  acceptAll,
  createGroup,
  encode,
  joinGroup,
  mlsMessageEncoder,
  processMessage,
  protocolVersions,
  wireformats,
} from 'ts-mls';
import { getEventHash, getPublicKey, type UnsignedEvent } from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import { getConversationKey, decrypt as nip44Decrypt } from 'nostr-tools/nip44';
import {
  buildKind445,
  buildKind445Nip44Exporter,
  buildPaytacaMlsEvent,
  commitAddMember,
  decodeMlsBytes,
  decodeMlsEventContent,
  decryptKind445Content,
  encodeMlsBytes,
  encryptMlsMessage,
  ensureMlsCrypto,
  generateMlsKeyPackage,
  innerKind9,
  keyPackageFromEvent,
  KIND_PAYTACA_ENVELOPE,
  MLS_KIND_APP,
  MLS_KIND_COMMIT,
  MLS_KIND_WELCOME,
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

describe('Paytaca legacy MLS envelope (kind 30078)', () => {
  it('builds the OPTN envelope fields and decodes inner kinds 30117/30118/30119', async () => {
    const kp = await generateMlsKeyPackage('aa'.repeat(32));
    const msg = {
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: kp.publicPackage,
    } as const;
    const mlsGroupId = 'bb'.repeat(32);
    const roomId = 'room-123';
    for (const kind of [MLS_KIND_APP, MLS_KIND_COMMIT, MLS_KIND_WELCOME]) {
      const evt = buildPaytacaMlsEvent(msg, kind, mlsGroupId, roomId);
      expect(evt.kind).toBe(KIND_PAYTACA_ENVELOPE);
      expect(evt.tags).toEqual([
        ['d', `paytaca:mls:${mlsGroupId}:${kind}`],
        ['h', mlsGroupId],
        ['r', roomId],
        ['k', String(kind)],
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

describe('Step 4 interop fixtures from actual OPTN and Paytaca code', () => {
  function bytesToB64(bytes: Uint8Array): string {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  it('opens the actual OPTN and Paytaca legacy kind 30078 envelopes', () => {
    for (const envelope of [fixture.optn_envelope, fixture.paytaca_envelope]) {
      const decoded = decodeMlsEventContent(envelope.content);
      expect(decoded.kind).toBe(MLS_KIND_APP);
      expect(decoded.bytes).not.toBeNull();
      expect(bytesToB64(decoded.bytes!)).toBe(fixture.mls_message_b64);
      expect(decodeMlsBytes(decoded.bytes!)).not.toBeNull();
      expect(envelope.kind).toBe(KIND_PAYTACA_ENVELOPE);
    }
    expect(fixture.optn_envelope.tags).toEqual(
      expect.arrayContaining([
        ['h', 'cc'.repeat(32)],
        ['r', 'room-step4-test'],
        ['k', String(MLS_KIND_APP)],
      ]),
    );
    expect(fixture.paytaca_envelope.tags.some((tag) => tag[0] === 'p')).toBe(true);
  });

  it('parses the actual Paytaca legacy key package event', () => {
    const kp = keyPackageFromEvent({
      tags: fixture.paytaca_key_package_event.tags,
      content: fixture.paytaca_key_package_event.content,
    });
    expect(kp).not.toBeNull();
    const sigHex = Array.from(kp!.leafNode.signaturePublicKey)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(sigHex).toBe(fixture.paytaca_key_package_leaf_signature_hex);
    const credHex = Array.from((kp!.leafNode.credential as { identity: Uint8Array }).identity)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(credHex).toBe(fixture.paytaca_key_package_credential_hex);
  });

  it('verifies the actual OPTN 0xF2F1 proof extension', () => {
    const extensionData = hexToBytes(fixture.optn_proof.extension_data_hex);
    const proof = decodeAccountIdentityProof(extensionData);
    expect(proof.request.ciphersuite).toBe(1);
    expect(proof.request.signatureScheme).toBe(0x0807);
    const extension = {
      extensionType: ACCOUNT_IDENTITY_PROOF_EXT,
      extensionData,
    } as unknown as CustomExtension;
    const credential: Credential = {
      credentialType: defaultCredentialTypes.basic,
      identity: hexToBytes(fixture.alice_pubkey_hex),
    };
    const leaf = {
      leafNodeSource: 'key_package',
      hpkePublicKey: new Uint8Array(32),
      signaturePublicKey: hexToBytes(fixture.optn_proof.mls_signature_public_key_hex),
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
