import { afterEach, describe, expect, it } from 'vitest';
import { getEventHash, getPublicKey } from 'nostr-tools';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { XWing } from '@hpke/hybridkem-x-wing';
import { createNsecSigner } from '../nsecSigner';
import {
  buildAccountIdentityProofV2,
  buildAccountIdentityProofV3,
  buildAccountIdentityProofV3Tbs,
  buildIdentityProofV2Template,
  buildIdentityProofV3Template,
  buildPqWelcomeHpkeInfo,
  createPqWelcomeGiftWrap,
  decodeAccountIdentityProofV3,
  decodeNostrRoutingComponent,
  decodeWelcomeWrapKeyComponent,
  deriveMlDsa44Keypair,
  deriveSuiteSlot,
  encodeMarmotPqWelcomePayload,
  encodeNostrRoutingComponent,
  encodePaddedPqWelcomePlain,
  encodeWelcomeWrapKeyComponent,
  encryptMarmotPqWelcomeV1,
  decryptMarmotPqWelcomeV1,
  unwrapPqWelcomeGiftWrap,
  verifyAccountIdentityProofV2,
  verifyAccountIdentityProofV3,
  WELCOME_WRAP_KEY_LEN,
} from './marmotV2';

function secretKey3(): Uint8Array {
  const sk = new Uint8Array(32);
  sk[31] = 3;
  return sk;
}

afterEach(() => {
  localStorage.clear();
});

describe('Marmot v2 authorization proofs', () => {
  it('matches the NIP-01 v2 event id test vector and verifies a signer-produced proof', async () => {
    const sk = secretKey3();
    const pubkey = getPublicKey(sk);
    expect(pubkey).toBe('f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9');
    const mlsKey = Uint8Array.from({ length: 32 }, (_, i) => i);
    const unsigned = buildIdentityProofV2Template({
      signerPubkey: pubkey, createdAt: 1700000000, ciphersuite: 1,
      signatureScheme: 0x0807, mlsSignatureKey: mlsKey,
    });
    expect(getEventHash(unsigned)).toBe('b7e9a15dd85990fb0f49c33db3cc9875f73986207b038404ceb6b7fec4e0af6b');
    const signer = createNsecSigner(sk);
    const proof = await buildAccountIdentityProofV2({
      signer, ciphersuite: 1, signatureScheme: 0x0807, mlsSignatureKey: mlsKey, createdAt: 1700000000,
    });
    expect(proof).toHaveLength(104);
    const verified = verifyAccountIdentityProofV2({
      proofBytes: proof, expectedAccountPubkey: pubkey, mlsSignatureKey: mlsKey,
      ciphersuite: 1, signatureScheme: 0x0807,
    });
    expect(bytesToHex(verified.signerPubkey)).toBe(pubkey);
    expect(verified.createdAt).toBe(1700000000);
  });

  it('matches the ML-DSA-44 v3 fixtures for pubkey hash, kind 490 id, TBS hash and verification', async () => {
    const seed = new Uint8Array(32);
    seed[31] = 1;
    const pair = deriveMlDsa44Keypair(seed);
    expect(pair.publicKey).toHaveLength(1312);
    expect(bytesToHex(sha256(pair.publicKey))).toBe('40e1dc0c5dabf496225cf8d8883d1862c899d15c4956c4805d52ec028fca5eee');
    const sk = secretKey3();
    const pubkey = getPublicKey(sk);
    const mlsKey = Uint8Array.from({ length: 32 }, (_, i) => i);
    const pqHash = sha256(pair.publicKey);
    const template = buildIdentityProofV3Template({
      signerPubkey: pubkey, createdAt: 1796000000, ciphersuite: 1,
      signatureScheme: 0x0807, mlsSignatureKey: mlsKey, pqPubkeyHash: pqHash,
    });
    expect(getEventHash(template)).toBe('209e3a3219fe0bf441f32e636a8abe454c06f92e62c28807fd51243d31c66861');
    const tbs = buildAccountIdentityProofV3Tbs({
      signerPubkey: hexToBytes(pubkey), createdAt: 1796000000, ciphersuite: 1,
      signatureScheme: 0x0807, mlsSignatureKey: mlsKey, pqPubkeyHash: pqHash,
    });
    expect(tbs).toHaveLength(109);
    expect(bytesToHex(sha256(tbs))).toBe('db7c622f615d13fd350c01e50261750206d97e88a6b163c9046f8f048b5efa2b');

    const signer = createNsecSigner(sk);
    const proof = await buildAccountIdentityProofV3({
      signer, ciphersuite: 1, signatureScheme: 0x0807, mlsSignatureKey: mlsKey,
      createdAt: 1796000000, pqSeed: seed, deterministic: true,
    });
    expect(proof).toHaveLength(3836);
    expect(decodeAccountIdentityProofV3(proof).pqSignature).toHaveLength(2420);
    const verified = verifyAccountIdentityProofV3({
      proofBytes: proof, expectedAccountPubkey: pubkey, mlsSignatureKey: mlsKey,
      ciphersuite: 1, signatureScheme: 0x0807,
    });
    expect(verified.classicalProof.createdAt).toBe(1796000000);

    const tampered = new Uint8Array(proof);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => verifyAccountIdentityProofV3({
      proofBytes: tampered, expectedAccountPubkey: pubkey, mlsSignatureKey: mlsKey,
      ciphersuite: 1, signatureScheme: 0x0807,
    })).toThrow(/ML-DSA-44/);
  });
});

describe('Marmot v2 routing, slots and import validation', () => {
  it('encodes and decodes 0x8004 routing with byte-sorted relays', () => {
    const id = new Uint8Array(32).fill(9);
    const encoded = encodeNostrRoutingComponent({ nostrGroupId: id, relays: ['wss://b.example', 'wss://a.example'] });
    const decoded = decodeNostrRoutingComponent(encoded);
    expect(decoded.nostrGroupId).toEqual(id);
    expect(decoded.relays).toEqual(['wss://a.example', 'wss://b.example']);
    const unsorted = new Uint8Array(encoded);
    // Swap relay contents by re-encoding manually is easier via encoder rejection.
    expect(() => decodeNostrRoutingComponent(unsorted.slice(0, unsorted.length - 1))).toThrow();
    expect(() => encodeNostrRoutingComponent({ nostrGroupId: id, relays: ['https://a.example'] })).toThrow();
  });

  it('derives deterministic secondary suite slots with the spec vector', () => {
    const slot = deriveSuiteSlot(new Uint8Array(32).fill(0x11), 0x0020);
    expect(bytesToHex(slot)).toBe('065cc2a7849248d2be4b28e06b083a9806350804eab30a9f928b463851e014a2');
  });

  it('validates and round-trips the 0x8014 welcome wrap key component', () => {
    const synthetic = encodeWelcomeWrapKeyComponent(new Uint8Array(1216).fill(1));
    expect(synthetic).toHaveLength(1220);
    expect(bytesToHex(synthetic).startsWith('647a44c001010101')).toBe(true);
    const decoded = decodeWelcomeWrapKeyComponent(synthetic);
    expect(decoded.kemId).toBe(0x647a);
    expect(decoded.publicKey).toHaveLength(WELCOME_WRAP_KEY_LEN);
    expect(() => decodeWelcomeWrapKeyComponent(synthetic.slice(0, 100))).toThrow();
  });
});

describe('Marmot kind 442 post-quantum Welcome', () => {
  it('matches the fixed hpke_info and plain hashes', () => {
    const info = buildPqWelcomeHpkeInfo({
      kemId: 0x647a, deliveryKind: 1,
      recipientPubkey: new Uint8Array(32).fill(0x22),
      wrapPubkey: new Uint8Array(1216).fill(1),
      keyPackageRef: new Uint8Array(48).fill(0x33),
    });
    expect(info).toHaveLength(120);
    expect(bytesToHex(sha256(info))).toBe('edef5fd120c5ff5e50c6e39cf576430ddfd522841ebfc3526c0b521db52d9810');
    const payload = encodeMarmotPqWelcomePayload(hexToBytes('00010003abcd'));
    expect(bytesToHex(payload)).toBe('0600010003abcd00');
    const plain = encodePaddedPqWelcomePlain(payload);
    expect(plain).toHaveLength(36);
    expect(bytesToHex(sha256(plain))).toBe('956a8fbfd5446c460eec3d98e68a07aae1e508fafae411dbd3f1163aeb0d7cbc');
  });

  it('encrypts/decrypts and unwraps a kind 442 gift wrap to the recipient', async () => {
    const kem = new XWing();
    const keypair = await kem.generateKeyPair();
    const wrapPubkey = new Uint8Array(await kem.serializePublicKey(keypair.publicKey));
    const wrapSecret = new Uint8Array(await kem.serializePrivateKey(keypair.privateKey));
    const recipientSk = new Uint8Array(32).fill(0x44);
    const recipientPubkey = getPublicKey(recipientSk);
    const mlsWelcome = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const keyPackageRef = new Uint8Array(32).fill(0x55);
    const encrypted = await encryptMarmotPqWelcomeV1({
      mlsWelcomeBytes: mlsWelcome,
      recipientPubkey: hexToBytes(recipientPubkey),
      wrapPubkey,
      keyPackageRef,
    });
    expect(encrypted.welcomeV1[0]).toBe(0x01);
    const decrypted = await decryptMarmotPqWelcomeV1({
      welcomeV1: encrypted.welcomeV1,
      wrapSecret,
      wrapPubkey,
      recipientPubkey: hexToBytes(recipientPubkey),
      keyPackageRef,
    });
    expect(decrypted.mlsWelcomeBytes).toEqual(mlsWelcome);
    expect(decrypted.hasRatchetTree).toBe(false);

    const wrap = createPqWelcomeGiftWrap({ recipientPubkey, welcomeV1: encrypted.welcomeV1 });
    expect(wrap.kind).toBe(1059);
    expect(wrap.tags).toEqual([['p', recipientPubkey]]);
    expect(JSON.stringify(wrap)).not.toContain('nostr');
    const recipientSigner = createNsecSigner(recipientSk);
    const unwrapped = await unwrapPqWelcomeGiftWrap({ wrap, recipientPubkey, signer: recipientSigner });
    expect(unwrapped.welcomeV1).toEqual(encrypted.welcomeV1);

    const wrongSk = new Uint8Array(32).fill(0x45);
    await expect(unwrapPqWelcomeGiftWrap({
      wrap, recipientPubkey, signer: createNsecSigner(wrongSk),
    })).rejects.toThrow();
  });

  it('leaves a non-target PQ welcome untouched when the wrap key does not match', async () => {
    const kem = new XWing();
    const keypair = await kem.generateKeyPair();
    const other = await kem.generateKeyPair();
    const wrapPubkey = new Uint8Array(await kem.serializePublicKey(keypair.publicKey));
    const otherWrapSecret = new Uint8Array(await kem.serializePrivateKey(other.privateKey));
    const encrypted = await encryptMarmotPqWelcomeV1({
      mlsWelcomeBytes: new Uint8Array([9, 9, 9]),
      recipientPubkey: new Uint8Array(32).fill(0x66),
      wrapPubkey,
      keyPackageRef: new Uint8Array(32).fill(0x77),
    });
    await expect(decryptMarmotPqWelcomeV1({
      welcomeV1: encrypted.welcomeV1,
      wrapSecret: otherWrapSecret,
      wrapPubkey,
      recipientPubkey: new Uint8Array(32).fill(0x66),
      keyPackageRef: new Uint8Array(32).fill(0x77),
    })).rejects.toThrow();
  });
});
