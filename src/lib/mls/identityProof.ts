// Marmot account identity proof v1 (LeafNode extension 0xF2F1).
// Adapted from OPTN Wallet MIT source: src/platform/desktop/nostr/mlsIdentityProof.ts
// (commit 338145d3e2 / 828b5f6c). Wire matches marmot-ts / darkmatter:
// BIP-340 Schnorr over SHA-256(canonical message).
//
// The current adopted Marmot profile replaces v1 with the app-data component
// 0x8009, but OPTN and existing Marmot v1 clients still use 0xF2F1. We add it
// to our key packages when the active signer can sign a raw Schnorr digest,
// accept peers without a proof (Paytaca), and reject a proof that is invalid.

import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes, bytesToHex } from '@noble/hashes/utils.js';
import {
  defaultCredentialTypes,
  makeCustomExtension,
  type Credential,
  type CredentialBasic,
  type CustomExtension,
  type LeafNode,
} from 'ts-mls';

export const ACCOUNT_IDENTITY_PROOF_EXT = 0xf2f1;
const ACCOUNT_IDENTITY_PROOF_VERSION = 1;
const ACCOUNT_IDENTITY_PROOF_DOMAIN = 'marmot.account-identity-proof.v1';
const ACCOUNT_IDENTITY_LEN = 32;
const SCHNORR_SIGNATURE_LEN = 64;

const MLS_SIGNATURE_SCHEME_BY_CIPHERSUITE: Record<number, number> = {
  1: 0x0807,
  2: 0x0403,
  3: 0x0807,
  4: 0x0808,
  5: 0x0603,
  6: 0x0808,
  7: 0x0503,
};

export function mlsSignatureScheme(ciphersuite: number): number {
  const scheme = MLS_SIGNATURE_SCHEME_BY_CIPHERSUITE[ciphersuite];
  if (scheme === undefined) {
    throw new Error(`Unknown MLS signature scheme for ciphersuite ${ciphersuite}`);
  }
  return scheme;
}

export interface AccountIdentityProofRequest {
  accountIdentity: Uint8Array;
  mlsSignaturePublicKey: Uint8Array;
  ciphersuite: number;
  signatureScheme: number;
}

export interface AccountIdentityProof {
  request: AccountIdentityProofRequest;
  signature: Uint8Array;
}

class BinaryWriter {
  private readonly chunks: number[] = [];

  uint8(n: number): this {
    this.chunks.push(n & 0xff);
    return this;
  }

  uint16(n: number): this {
    this.chunks.push((n >> 8) & 0xff, n & 0xff);
    return this;
  }

  bytes(b: Uint8Array): this {
    for (let i = 0; i < b.length; i += 1) this.chunks.push(b[i]!);
    return this;
  }

  build(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

class BinaryReader {
  private offset = 0;

  constructor(private readonly data: Uint8Array) {}

  uint8(): number {
    if (this.offset >= this.data.length) throw new Error('proof truncated');
    return this.data[this.offset++]!;
  }

  uint16(): number {
    const hi = this.uint8();
    const lo = this.uint8();
    return (hi << 8) | lo;
  }

  bytes(n: number): Uint8Array {
    if (this.offset + n > this.data.length) throw new Error('proof truncated');
    const out = this.data.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  end(): void {
    if (this.offset !== this.data.length) throw new Error('proof trailing bytes');
  }
}

function canonicalMessage(request: AccountIdentityProofRequest): Uint8Array {
  return new BinaryWriter()
    .bytes(new TextEncoder().encode(ACCOUNT_IDENTITY_PROOF_DOMAIN))
    .uint8(0)
    .uint16(ACCOUNT_IDENTITY_PROOF_EXT)
    .uint8(ACCOUNT_IDENTITY_PROOF_VERSION)
    .uint16(request.ciphersuite)
    .uint16(request.signatureScheme)
    .uint16(request.accountIdentity.length)
    .bytes(request.accountIdentity)
    .uint16(request.mlsSignaturePublicKey.length)
    .bytes(request.mlsSignaturePublicKey)
    .build();
}

export function accountIdentityProofSigningDigest(
  request: AccountIdentityProofRequest,
): Uint8Array {
  return sha256(canonicalMessage(request));
}

export function signAccountIdentityProof(
  request: AccountIdentityProofRequest,
  secretKey: Uint8Array,
): Uint8Array {
  return schnorr.sign(accountIdentityProofSigningDigest(request), secretKey);
}

export function encodeAccountIdentityProof(proof: AccountIdentityProof): Uint8Array {
  if (proof.request.accountIdentity.length !== ACCOUNT_IDENTITY_LEN) {
    throw new Error('account identity must be exactly 32 bytes');
  }
  if (proof.signature.length !== SCHNORR_SIGNATURE_LEN) {
    throw new Error('proof signature must be exactly 64 bytes');
  }
  return new BinaryWriter()
    .uint8(ACCOUNT_IDENTITY_PROOF_VERSION)
    .uint16(proof.request.ciphersuite)
    .uint16(proof.request.signatureScheme)
    .bytes(proof.request.accountIdentity)
    .uint16(proof.request.mlsSignaturePublicKey.length)
    .bytes(proof.request.mlsSignaturePublicKey)
    .bytes(proof.signature)
    .build();
}

export function decodeAccountIdentityProof(data: Uint8Array): AccountIdentityProof {
  const reader = new BinaryReader(data);
  const version = reader.uint8();
  if (version !== ACCOUNT_IDENTITY_PROOF_VERSION) {
    throw new Error(`unsupported proof version ${version}`);
  }
  const ciphersuite = reader.uint16();
  const signatureScheme = reader.uint16();
  const accountIdentity = reader.bytes(ACCOUNT_IDENTITY_LEN);
  const keyLen = reader.uint16();
  const mlsSignaturePublicKey = reader.bytes(keyLen);
  const signature = reader.bytes(SCHNORR_SIGNATURE_LEN);
  reader.end();
  return {
    request: {
      accountIdentity,
      mlsSignaturePublicKey,
      ciphersuite,
      signatureScheme,
    },
    signature,
  };
}

export function makeAccountIdentityProofExtension(
  proof: AccountIdentityProof,
): CustomExtension {
  return makeCustomExtension({
    extensionType: ACCOUNT_IDENTITY_PROOF_EXT,
    extensionData: encodeAccountIdentityProof(proof),
  });
}

export function buildAccountIdentityProofExtension(params: {
  accountIdentity: Uint8Array;
  mlsSignaturePublicKey: Uint8Array;
  ciphersuite: number;
  identitySecret: Uint8Array;
}): CustomExtension {
  const request: AccountIdentityProofRequest = {
    accountIdentity: params.accountIdentity,
    mlsSignaturePublicKey: params.mlsSignaturePublicKey,
    ciphersuite: params.ciphersuite,
    signatureScheme: mlsSignatureScheme(params.ciphersuite),
  };
  return makeAccountIdentityProofExtension({
    request,
    signature: signAccountIdentityProof(request, params.identitySecret),
  });
}

export async function buildAccountIdentityProofExtensionWithSigner(params: {
  accountIdentity: Uint8Array;
  mlsSignaturePublicKey: Uint8Array;
  ciphersuite: number;
  signDigest: (digest: Uint8Array) => Promise<Uint8Array>;
}): Promise<CustomExtension> {
  const request: AccountIdentityProofRequest = {
    accountIdentity: params.accountIdentity,
    mlsSignaturePublicKey: params.mlsSignaturePublicKey,
    ciphersuite: params.ciphersuite,
    signatureScheme: mlsSignatureScheme(params.ciphersuite),
  };
  const digest = accountIdentityProofSigningDigest(request);
  const signature = await params.signDigest(digest);
  if (!(signature instanceof Uint8Array) || signature.length !== SCHNORR_SIGNATURE_LEN) {
    throw new Error('identity proof signer returned an invalid Schnorr signature');
  }
  return makeAccountIdentityProofExtension({ request, signature });
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** 64-char hex npub from a basic credential. Accepts 32-byte or 64-byte hex. */
export function credentialPubkeyHex(credential: Credential): string | null {
  if (credential.credentialType !== defaultCredentialTypes.basic) return null;
  const identity = (credential as CredentialBasic).identity;
  if (identity.length === 32) return bytesToHex(identity);
  if (identity.length === 64) {
    const text = new TextDecoder().decode(identity);
    if (/^[0-9a-f]{64}$/i.test(text)) return text.toLowerCase();
  }
  return null;
}

export function hasAccountIdentityProof(leaf: LeafNode): boolean {
  return leaf.extensions.some(
    (extension) => extension.extensionType === ACCOUNT_IDENTITY_PROOF_EXT,
  );
}

function verifyProofExtension(
  leaf: LeafNode,
  extension: CustomExtension,
  ciphersuite: number,
): void {
  const pubkeyHex = credentialPubkeyHex(leaf.credential);
  if (!pubkeyHex) throw new Error('leaf credential is not a Nostr pubkey');
  const accountIdentityBytes = hexToBytes(pubkeyHex);
  const proof = decodeAccountIdentityProof(extension.extensionData);
  if (!bytesEqual(proof.request.accountIdentity, accountIdentityBytes)) {
    throw new Error('proof account identity does not match credential identity');
  }
  if (!bytesEqual(proof.request.mlsSignaturePublicKey, leaf.signaturePublicKey)) {
    throw new Error('proof MLS signature key does not match leaf signature key');
  }
  if (proof.request.ciphersuite !== ciphersuite) {
    throw new Error('proof ciphersuite does not match expected ciphersuite');
  }
  if (proof.request.signatureScheme !== mlsSignatureScheme(ciphersuite)) {
    throw new Error('proof signature scheme does not match ciphersuite');
  }
  const digest = accountIdentityProofSigningDigest(proof.request);
  if (!schnorr.verify(proof.signature, digest, accountIdentityBytes)) {
    throw new Error('proof signature does not verify for credential identity');
  }
}

/** Validate a leaf that must carry the v1 proof (OPTN / legacy Marmot). */
export function verifyLeafAccountIdentityProof(leaf: LeafNode, ciphersuite: number): void {
  const extension = leaf.extensions.find(
    (extension): extension is CustomExtension =>
      extension.extensionType === ACCOUNT_IDENTITY_PROOF_EXT,
  );
  if (!extension) {
    throw new Error('missing marmot.account-identity-proof.v1 LeafNode extension');
  }
  verifyProofExtension(leaf, extension, ciphersuite);
}

/**
 * Validate a peer leaf: a missing proof is accepted for Paytaca compatibility,
 * but a proof that is present must be valid or the peer is refused.
 */
export function verifyPeerLeafAccountIdentityProof(leaf: LeafNode, ciphersuite: number): void {
  const extension = leaf.extensions.find(
    (extension): extension is CustomExtension =>
      extension.extensionType === ACCOUNT_IDENTITY_PROOF_EXT,
  );
  if (!extension) return;
  verifyProofExtension(leaf, extension, ciphersuite);
}
