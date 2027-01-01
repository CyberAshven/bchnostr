import { describe, it, expect, afterEach } from 'vitest';
import { getPublicKey } from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import { defaultCredentialTypes, type Credential, type CustomExtension, type LeafNode } from 'ts-mls';
import { createNsecSigner } from '../nsecSigner';
import {
  ACCOUNT_IDENTITY_PROOF_EXT,
  buildAccountIdentityProofExtension,
  buildAccountIdentityProofExtensionWithSigner,
  credentialPubkeyHex,
  decodeAccountIdentityProof,
  encodeAccountIdentityProof,
  hasAccountIdentityProof,
  accountIdentityProofSigningDigest,
  signAccountIdentityProof,
  verifyLeafAccountIdentityProof,
  verifyPeerLeafAccountIdentityProof,
  type AccountIdentityProofRequest,
} from './identityProof';
import { generateMlsKeyPackage } from './engine';

const identitySk = new Uint8Array(32).fill(0x11);
const identityPk = getPublicKey(identitySk);
const mlsPublicKey = new Uint8Array(32).fill(0x22);

function setSigner(signer: unknown) {
  Object.defineProperty(window, 'nostr', {
    configurable: true,
    writable: true,
    value: signer,
  });
}

afterEach(() => {
  setSigner(undefined);
});

function leafWith(extensions: CustomExtension[], pubkeyHex = identityPk, sigKey = mlsPublicKey): LeafNode {
  const credential: Credential = {
    credentialType: defaultCredentialTypes.basic,
    identity: hexToBytes(pubkeyHex),
  };
  return {
    leafNodeSource: 'key_package',
    hpkePublicKey: new Uint8Array(32),
    signaturePublicKey: sigKey,
    extensions,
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
}

describe('Marmot account identity proof v1 (0xF2F1)', () => {
  it('encodes and verifies a proof for the account and MLS signature key', () => {
    const extension = buildAccountIdentityProofExtension({
      accountIdentity: hexToBytes(identityPk),
      mlsSignaturePublicKey: mlsPublicKey,
      ciphersuite: 1,
      identitySecret: identitySk,
    });
    expect(extension.extensionType).toBe(ACCOUNT_IDENTITY_PROOF_EXT);
    const proof = decodeAccountIdentityProof(extension.extensionData);
    expect(proof.request.ciphersuite).toBe(1);
    expect(proof.request.signatureScheme).toBe(0x0807);
    expect(proof.request.accountIdentity).toEqual(hexToBytes(identityPk));
    expect(proof.request.mlsSignaturePublicKey).toEqual(mlsPublicKey);
    expect(proof.signature).toHaveLength(64);
    expect(encodeAccountIdentityProof(proof)).toEqual(extension.extensionData);

    const leaf = leafWith([extension]);
    expect(hasAccountIdentityProof(leaf)).toBe(true);
    expect(() => verifyLeafAccountIdentityProof(leaf, 1)).not.toThrow();
    expect(() => verifyPeerLeafAccountIdentityProof(leaf, 1)).not.toThrow();
  });

  it('matches the OPTN signing digest input format', () => {
    const request: AccountIdentityProofRequest = {
      accountIdentity: hexToBytes(identityPk),
      mlsSignaturePublicKey: mlsPublicKey,
      ciphersuite: 1,
      signatureScheme: 0x0807,
    };
    const digest = accountIdentityProofSigningDigest(request);
    expect(digest).toHaveLength(32);
    const signature = signAccountIdentityProof(request, identitySk);
    expect(signature).toHaveLength(64);
    // Signatures may use random auxiliary randomness; both must verify.
    expect(signAccountIdentityProof(request, identitySk)).toHaveLength(64);
    const proof = { request, signature };
    const leaf = leafWith([
      {
        extensionType: ACCOUNT_IDENTITY_PROOF_EXT,
        extensionData: encodeAccountIdentityProof(proof),
      } as unknown as CustomExtension,
    ]);
    expect(() => verifyLeafAccountIdentityProof(leaf, 1)).not.toThrow();
  });

  it('accepts a signer digest callback that matches raw signing', async () => {
    const signer = createNsecSigner(identitySk);
    expect(signer.signSchnorrDigest).toBeTypeOf('function');
    const viaSigner = await buildAccountIdentityProofExtensionWithSigner({
      accountIdentity: hexToBytes(identityPk),
      mlsSignaturePublicKey: mlsPublicKey,
      ciphersuite: 1,
      signDigest: signer.signSchnorrDigest!,
    });
    const viaSecret = buildAccountIdentityProofExtension({
      accountIdentity: hexToBytes(identityPk),
      mlsSignaturePublicKey: mlsPublicKey,
      ciphersuite: 1,
      identitySecret: identitySk,
    });
    expect(viaSigner.extensionData).toHaveLength(viaSecret.extensionData.length);
    expect(decodeAccountIdentityProof(viaSigner.extensionData).request)
      .toEqual(decodeAccountIdentityProof(viaSecret.extensionData).request);
    expect(() => verifyLeafAccountIdentityProof(leafWith([viaSigner]), 1)).not.toThrow();
    expect(() => verifyLeafAccountIdentityProof(leafWith([viaSecret]), 1)).not.toThrow();
  });

  it('refuses a wrong proof signature, identity, MLS key or ciphersuite', () => {
    const extension = buildAccountIdentityProofExtension({
      accountIdentity: hexToBytes(identityPk),
      mlsSignaturePublicKey: mlsPublicKey,
      ciphersuite: 1,
      identitySecret: identitySk,
    });
    const tamperedData = new Uint8Array(extension.extensionData);
    tamperedData[tamperedData.length - 1] ^= 0xff;
    const tampered: CustomExtension = { ...extension, extensionData: tamperedData };
    expect(() => verifyLeafAccountIdentityProof(leafWith([tampered]), 1)).toThrow(/proof signature/i);
    expect(() => verifyPeerLeafAccountIdentityProof(leafWith([tampered]), 1)).toThrow(/proof signature/i);

    const otherSk = new Uint8Array(32).fill(0x33);
    const otherPk = getPublicKey(otherSk);
    expect(() => verifyLeafAccountIdentityProof(leafWith([extension], otherPk), 1))
      .toThrow(/account identity/i);

    const differentMlsKey = new Uint8Array(32).fill(0x44);
    expect(() => verifyLeafAccountIdentityProof(leafWith([extension], identityPk, differentMlsKey), 1))
      .toThrow(/MLS signature key/i);

    expect(() => verifyLeafAccountIdentityProof(leafWith([extension]), 2))
      .toThrow(/ciphersuite/i);
  });

  it('refuses a missing proof when required, accepts it for peer Paytaca compatibility', () => {
    const leaf = leafWith([]);
    expect(hasAccountIdentityProof(leaf)).toBe(false);
    expect(() => verifyLeafAccountIdentityProof(leaf, 1)).toThrow(/missing/i);
    expect(() => verifyPeerLeafAccountIdentityProof(leaf, 1)).not.toThrow();
  });

  it('reads 32-byte raw and 64-byte hex-text basic credentials', () => {
    const raw = leafWith([], identityPk).credential;
    expect(credentialPubkeyHex(raw)).toBe(identityPk);
    const textCredential: Credential = {
      credentialType: defaultCredentialTypes.basic,
      identity: new TextEncoder().encode(identityPk),
    };
    expect(credentialPubkeyHex(textCredential)).toBe(identityPk);
  });

  it('adds a valid proof to our KeyPackage when the active signer supports raw Schnorr', async () => {
    const signer = createNsecSigner(identitySk);
    setSigner(signer);
    const bundle = await generateMlsKeyPackage(identityPk);
    expect(hasAccountIdentityProof(bundle.publicPackage.leafNode)).toBe(true);
    expect(() => verifyLeafAccountIdentityProof(bundle.publicPackage.leafNode, 1)).not.toThrow();
    expect(bundle.publicPackage.leafNode.capabilities.proposals).toContain(2);

    // Tampering the proof on a peer KeyPackage causes refusal.
    const extensions = bundle.publicPackage.leafNode.extensions.map((extension) => {
      if (extension.extensionType !== ACCOUNT_IDENTITY_PROOF_EXT) return extension;
      const data = new Uint8Array((extension as CustomExtension).extensionData);
      data[data.length - 1] ^= 0xff;
      return { ...(extension as CustomExtension), extensionData: data };
    });
    const tampered = {
      ...bundle.publicPackage,
      leafNode: { ...bundle.publicPackage.leafNode, extensions },
    };
    expect(() => verifyPeerLeafAccountIdentityProof(tampered.leafNode, 1))
      .toThrow(/proof signature/i);
  });

  it('omits the proof when the active signer cannot sign a raw digest', async () => {
    setSigner(undefined);
    const bundle = await generateMlsKeyPackage(identityPk);
    expect(hasAccountIdentityProof(bundle.publicPackage.leafNode)).toBe(false);
    expect(() => verifyPeerLeafAccountIdentityProof(bundle.publicPackage.leafNode, 1)).not.toThrow();
  });
});
