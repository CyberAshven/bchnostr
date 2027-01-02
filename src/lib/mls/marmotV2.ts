// Marmot v2 additions: account identity proof v2 (0x8009), hybrid v3
// (0x8011 / ML-DSA-44), kind 442 post-quantum welcomes with 0x8014 wrap keys,
// 0x8004 routing decoding and deterministic secondary suite slots.

import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  nip44,
  verifyEvent,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { CipherSuite, HkdfSha384 } from '@hpke/core';
import { XWing } from '@hpke/hybridkem-x-wing';
import { Chacha20Poly1305 } from '@hpke/chacha20poly1305';
import {
  getAppDataDictionary,
  makeAppDataDictionaryExtension,
  type ComponentData,
  type CustomExtension,
  type KeyPackage,
  type LeafNode,
} from 'ts-mls';
import type { Nip44Signer } from '../giftwrap';
import {
  encodeAdminPolicy,
  encodeGroupProfile,
  encodeLifecycleActive,
  encodeNostrRouting,
} from './marmot';

export const COMP_APP_COMPONENTS = 0x0001;
export const COMP_BCHNOSTR_VISIBILITY = 0x7f01;
export const COMP_ACCOUNT_IDENTITY_PROOF_V2 = 0x8009;
export const COMP_ACCOUNT_IDENTITY_PROOF_V3 = 0x8011;
export const COMP_WELCOME_WRAP_KEY = 0x8014;
export const COMP_NOSTR_ROUTING = 0x8004;
export const COMP_LAST_RESORT = 0x0004;
export const COMP_PROFILE = 0x8001;
export const COMP_ADMIN_POLICY = 0x8003;
export const COMP_LIFECYCLE = 0x800c;

export const KIND_IDENTITY_PROOF_V2 = 450;
export const KIND_IDENTITY_PROOF_V3 = 490;
export const KIND_PQ_WELCOME = 442;
export const KIND_LEGACY_WELCOME = 444;
export const KIND_KEY_PACKAGE = 30443;

export const HPKE_KEM_MLKEM768_X25519 = 0x647a;
export const WELCOME_WRAP_KEY_LEN = 1216;
export const WELCOME_WRAP_ENC_LEN = 1120;
export const MST_QUOTE = 'Authorize this MLS leaf key for my Marmot account';
export const V3_QUOTE = 'Authorize this MLS leaf key and post-quantum key for my Marmot account';
const V2_D_TAG = 'marmot.account-identity-proof.v2';
const V3_D_TAG = 'marmot.account-identity-proof.v3';
const V3_PQ_CONTEXT = new TextEncoder().encode('marmot.account-identity-proof.v3');
const PQ_SEED_STORAGE_PREFIX = 'bchnostr:marmot:pq-seed:';

export interface MarmotProofSigner {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEvent & { id?: string }): Promise<Event>;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function u16be(n: number): Uint8Array {
  return new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
}

function u32be(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

function u64be(n: number | bigint): Uint8Array {
  let value = BigInt(n);
  const out = new Uint8Array(8);
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

function readU64be(bytes: Uint8Array, offset: number): bigint {
  let value = 0n;
  for (let i = 0; i < 8; i++) value = (value << 8n) | BigInt(bytes[offset + i]);
  return value;
}

export function hex4(n: number): string {
  return `0x${n.toString(16).padStart(4, '0')}`;
}

/** QUIC variable-length integer (Marmot binary profile canonical encoding). */
export function encodeQuicVarint(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid QUIC varint');
  if (n < 64) return new Uint8Array([n]);
  if (n < 16384) return new Uint8Array([0x40 | (n >> 8), n & 0xff]);
  if (n < 1073741824) {
    return new Uint8Array([0x80 | ((n >>> 24) & 0x3f), (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  }
  if (n <= Number.MAX_SAFE_INTEGER) {
    const hi = Math.floor(n / 0x100000000);
    const lo = n >>> 0;
    return new Uint8Array([
      0xc0 | ((hi >>> 24) & 0x3f), (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff,
      (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff,
    ]);
  }
  throw new Error('QUIC varint too large');
}

export interface QuicVarintResult {
  value: number;
  next: number;
}

export function decodeQuicVarint(bytes: Uint8Array, offset = 0): QuicVarintResult {
  if (offset >= bytes.length) throw new Error('QUIC varint truncated');
  const first = bytes[offset];
  const size = 1 << (first >>> 6);
  if (offset + size > bytes.length) throw new Error('QUIC varint truncated');
  let value = first & 0x3f;
  for (let i = 1; i < size; i++) value = value * 256 + bytes[offset + i];
  if (size === 1 && value >= 64) throw new Error('Non-canonical QUIC varint');
  if (size === 2 && value < 64) throw new Error('Non-canonical QUIC varint');
  if (size === 4 && value < 16384) throw new Error('Non-canonical QUIC varint');
  if (size === 8 && value < 1073741824) throw new Error('Non-canonical QUIC varint');
  return { value, next: offset + size };
}

/** NIP-44 padded_len without the 65,535 cap (used by Marmot PQ Welcome). */
export function marmotPaddedLen(len: number): number {
  if (!Number.isSafeInteger(len) || len < 1) throw new Error('expected positive integer');
  if (len <= 32) return 32;
  const nextPower = 1 << (Math.floor(Math.log2(len - 1)) + 1);
  const chunk = nextPower <= 256 ? 32 : nextPower / 8;
  return chunk * (Math.floor((len - 1) / chunk) + 1);
}

// ── Authorization proofs (0x8009 / 0x8011) ────────────────────────

export interface MarmotAuthorizationProof {
  signerPubkey: Uint8Array;
  createdAt: number;
  signature: Uint8Array;
}

export function encodeMarmotAuthorizationProof(proof: MarmotAuthorizationProof): Uint8Array {
  if (proof.signerPubkey.length !== 32) throw new Error('Proof signer pubkey must be 32 bytes');
  if (!Number.isSafeInteger(proof.createdAt) || proof.createdAt < 1 || proof.createdAt > 9007199254740991) {
    throw new Error('Proof created_at must be 1..2^53-1');
  }
  if (proof.signature.length !== 64) throw new Error('Proof signature must be 64 bytes');
  return concatBytes(proof.signerPubkey, u64be(proof.createdAt), proof.signature);
}

export function decodeMarmotAuthorizationProof(data: Uint8Array): MarmotAuthorizationProof {
  if (data.length !== 104) throw new Error('MarmotAuthorizationProof must be exactly 104 bytes');
  const signerPubkey = data.slice(0, 32);
  const createdBig = readU64be(data, 32);
  if (createdBig < 1n || createdBig > 9007199254740991n) throw new Error('Proof created_at out of range');
  return {
    signerPubkey,
    createdAt: Number(createdBig),
    signature: data.slice(40, 104),
  };
}

export function buildIdentityProofV2Template(params: {
  signerPubkey: string;
  createdAt: number;
  ciphersuite: number;
  signatureScheme: number;
  mlsSignatureKey: Uint8Array;
}): UnsignedEvent {
  if (!/^[0-9a-f]{64}$/.test(params.signerPubkey)) throw new Error('Signer pubkey must be lowercase hex');
  if (!Number.isSafeInteger(params.createdAt) || params.createdAt < 1) throw new Error('Invalid created_at');
  if (params.mlsSignatureKey.length < 1 || params.mlsSignatureKey.length > 8192) {
    throw new Error('Invalid MLS signature key length');
  }
  return {
    pubkey: params.signerPubkey,
    created_at: params.createdAt,
    kind: KIND_IDENTITY_PROOF_V2,
    tags: [
      ['d', V2_D_TAG],
      ['component', '0x8009'],
      ['ciphersuite', hex4(params.ciphersuite)],
      ['signature_scheme', hex4(params.signatureScheme)],
      ['mls_signature_key', bytesToHex(params.mlsSignatureKey)],
    ],
    content: MST_QUOTE,
  };
}

export async function buildAccountIdentityProofV2(params: {
  signer: MarmotProofSigner;
  ciphersuite: number;
  signatureScheme: number;
  mlsSignatureKey: Uint8Array;
  createdAt?: number;
}): Promise<Uint8Array> {
  const pubkey = (await params.signer.getPublicKey()).toLowerCase();
  const createdAt = params.createdAt ?? Math.floor(Date.now() / 1000);
  const unsigned = buildIdentityProofV2Template({
    signerPubkey: pubkey, createdAt, ciphersuite: params.ciphersuite,
    signatureScheme: params.signatureScheme, mlsSignatureKey: params.mlsSignatureKey,
  });
  const id = getEventHash(unsigned);
  const signed = await params.signer.signEvent({ ...unsigned, id });
  if (!verifyEvent(signed)) throw new Error('Signer returned an invalid v2 identity proof event');
  if (signed.pubkey.toLowerCase() !== pubkey || signed.kind !== KIND_IDENTITY_PROOF_V2
    || signed.created_at !== createdAt || signed.content !== MST_QUOTE
    || JSON.stringify(signed.tags) !== JSON.stringify(unsigned.tags)) {
    throw new Error('Signer changed v2 identity proof signing fields');
  }
  return encodeMarmotAuthorizationProof({
    signerPubkey: hexToBytes(pubkey), createdAt, signature: hexToBytes(signed.sig),
  });
}

function verifyCommonProofAgainstTemplate(proof: MarmotAuthorizationProof, unsigned: UnsignedEvent): void {
  const eventId = getEventHash(unsigned);
  if (!schnorr.verify(proof.signature, hexToBytes(eventId), proof.signerPubkey)) {
    throw new Error('identity proof signature is invalid');
  }
}

export function verifyAccountIdentityProofV2(params: {
  proofBytes: Uint8Array;
  expectedAccountPubkey: string;
  mlsSignatureKey: Uint8Array;
  ciphersuite: number;
  signatureScheme: number;
}): MarmotAuthorizationProof {
  const proof = decodeMarmotAuthorizationProof(params.proofBytes);
  const signerHex = bytesToHex(proof.signerPubkey);
  if (signerHex !== params.expectedAccountPubkey.toLowerCase()) {
    throw new Error('v2 proof signer does not match BasicCredential identity');
  }
  if (params.proofBytes.length !== 104) throw new Error('v2 proof length is invalid');
  const unsigned = buildIdentityProofV2Template({
    signerPubkey: signerHex,
    createdAt: proof.createdAt,
    ciphersuite: params.ciphersuite,
    signatureScheme: params.signatureScheme,
    mlsSignatureKey: params.mlsSignatureKey,
  });
  verifyCommonProofAgainstTemplate(proof, unsigned);
  return proof;
}

// ── Account identity proof v3 (0x8011 / ML-DSA-44) ────────────────

export const V3_PROOF_SIZE = 3836;
export const V3_PQ_PUBKEY_LEN = 1312;
export const V3_PQ_SIGNATURE_LEN = 2420;

export interface AccountIdentityProofV3 {
  classicalProof: Uint8Array;
  pqPubkey: Uint8Array;
  pqSignature: Uint8Array;
}

export function encodeAccountIdentityProofV3(proof: AccountIdentityProofV3): Uint8Array {
  if (proof.classicalProof.length !== 104) throw new Error('v3 classical proof must be 104 bytes');
  if (proof.pqPubkey.length !== V3_PQ_PUBKEY_LEN) throw new Error('v3 pq_pubkey must be 1312 bytes');
  if (proof.pqSignature.length !== V3_PQ_SIGNATURE_LEN) throw new Error('v3 pq_signature must be 2420 bytes');
  return concatBytes(proof.classicalProof, proof.pqPubkey, proof.pqSignature);
}

export function decodeAccountIdentityProofV3(data: Uint8Array): AccountIdentityProofV3 {
  if (data.length !== V3_PROOF_SIZE) throw new Error('AccountIdentityProofV3 must be exactly 3836 bytes');
  return {
    classicalProof: data.slice(0, 104),
    pqPubkey: data.slice(104, 104 + V3_PQ_PUBKEY_LEN),
    pqSignature: data.slice(104 + V3_PQ_PUBKEY_LEN),
  };
}

export function getOrCreateMarmotPqSeed(pubkey: string): Uint8Array {
  const key = `${PQ_SEED_STORAGE_PREFIX}${pubkey.toLowerCase()}`;
  try {
    const stored = localStorage.getItem(key);
    if (stored && /^[0-9a-f]{64}$/i.test(stored)) return hexToBytes(stored.toLowerCase());
  } catch { /* storage unavailable */ }
  const seed = crypto.getRandomValues(new Uint8Array(32));
  try { localStorage.setItem(key, bytesToHex(seed)); } catch { /* ignore */ }
  return seed;
}

export function setMarmotPqSeedForTest(pubkey: string, seed: Uint8Array): void {
  if (seed.length !== 32) throw new Error('PQ seed must be 32 bytes');
  localStorage.setItem(`${PQ_SEED_STORAGE_PREFIX}${pubkey.toLowerCase()}`, bytesToHex(seed));
}

export function deriveMlDsa44Keypair(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (seed.length !== 32) throw new Error('ML-DSA-44 seed must be 32 bytes');
  return ml_dsa44.keygen(seed);
}

export function buildIdentityProofV3Template(params: {
  signerPubkey: string;
  createdAt: number;
  ciphersuite: number;
  signatureScheme: number;
  mlsSignatureKey: Uint8Array;
  pqPubkeyHash: Uint8Array;
}): UnsignedEvent {
  if (!/^[0-9a-f]{64}$/.test(params.signerPubkey)) throw new Error('Signer pubkey must be lowercase hex');
  if (params.pqPubkeyHash.length !== 32) throw new Error('PQ pubkey hash must be 32 bytes');
  if (params.mlsSignatureKey.length < 1 || params.mlsSignatureKey.length > 8192) {
    throw new Error('Invalid MLS signature key length');
  }
  return {
    pubkey: params.signerPubkey,
    created_at: params.createdAt,
    kind: KIND_IDENTITY_PROOF_V3,
    tags: [
      ['d', V3_D_TAG],
      ['component', '0x8011'],
      ['ciphersuite', hex4(params.ciphersuite)],
      ['signature_scheme', hex4(params.signatureScheme)],
      ['mls_signature_key', bytesToHex(params.mlsSignatureKey)],
      ['pq_pubkey_hash', bytesToHex(params.pqPubkeyHash)],
    ],
    content: V3_QUOTE,
  };
}

export function buildAccountIdentityProofV3Tbs(params: {
  signerPubkey: Uint8Array;
  createdAt: number;
  ciphersuite: number;
  signatureScheme: number;
  mlsSignatureKey: Uint8Array;
  pqPubkeyHash: Uint8Array;
}): Uint8Array {
  if (params.signerPubkey.length !== 32) throw new Error('Signer pubkey must be 32 bytes');
  if (params.pqPubkeyHash.length !== 32) throw new Error('PQ pubkey hash must be 32 bytes');
  if (params.mlsSignatureKey.length < 1 || params.mlsSignatureKey.length > 8192) throw new Error('Invalid MLS signature key length');
  return concatBytes(
    params.signerPubkey,
    u64be(params.createdAt),
    u16be(params.ciphersuite),
    u16be(params.signatureScheme),
    encodeQuicVarint(params.mlsSignatureKey.length),
    params.mlsSignatureKey,
    params.pqPubkeyHash,
  );
}

export async function buildAccountIdentityProofV3(params: {
  signer: MarmotProofSigner;
  ciphersuite: number;
  signatureScheme: number;
  mlsSignatureKey: Uint8Array;
  createdAt?: number;
  pqSeed?: Uint8Array;
  deterministic?: boolean;
}): Promise<Uint8Array> {
  const pubkey = (await params.signer.getPublicKey()).toLowerCase();
  const createdAt = params.createdAt ?? Math.floor(Date.now() / 1000);
  const seed = params.pqSeed ?? getOrCreateMarmotPqSeed(pubkey);
  const pq = deriveMlDsa44Keypair(seed);
  const pqHash = sha256(pq.publicKey);
  const unsigned = buildIdentityProofV3Template({
    signerPubkey: pubkey, createdAt, ciphersuite: params.ciphersuite,
    signatureScheme: params.signatureScheme, mlsSignatureKey: params.mlsSignatureKey,
    pqPubkeyHash: pqHash,
  });
  const id = getEventHash(unsigned);
  const signed = await params.signer.signEvent({ ...unsigned, id });
  if (!verifyEvent(signed)) throw new Error('Signer returned an invalid v3 classical proof event');
  if (signed.pubkey.toLowerCase() !== pubkey || signed.kind !== KIND_IDENTITY_PROOF_V3
    || signed.created_at !== createdAt || signed.content !== V3_QUOTE
    || JSON.stringify(signed.tags) !== JSON.stringify(unsigned.tags)) {
    throw new Error('Signer changed v3 identity proof signing fields');
  }
  const classicalProof = encodeMarmotAuthorizationProof({
    signerPubkey: hexToBytes(pubkey), createdAt, signature: hexToBytes(signed.sig),
  });
  const tbs = buildAccountIdentityProofV3Tbs({
    signerPubkey: hexToBytes(pubkey), createdAt, ciphersuite: params.ciphersuite,
    signatureScheme: params.signatureScheme, mlsSignatureKey: params.mlsSignatureKey,
    pqPubkeyHash: pqHash,
  });
  const pqSignature = ml_dsa44.sign(tbs, pq.secretKey, {
    context: V3_PQ_CONTEXT,
    ...(params.deterministic ? { extraEntropy: false as const } : {}),
  });
  return encodeAccountIdentityProofV3({ classicalProof, pqPubkey: pq.publicKey, pqSignature });
}

export function verifyAccountIdentityProofV3(params: {
  proofBytes: Uint8Array;
  expectedAccountPubkey: string;
  mlsSignatureKey: Uint8Array;
  ciphersuite: number;
  signatureScheme: number;
}): { classicalProof: MarmotAuthorizationProof; pqPubkey: Uint8Array } {
  const proof = decodeAccountIdentityProofV3(params.proofBytes);
  const classical = decodeMarmotAuthorizationProof(proof.classicalProof);
  const signerHex = bytesToHex(classical.signerPubkey);
  if (signerHex !== params.expectedAccountPubkey.toLowerCase()) {
    throw new Error('v3 proof signer does not match BasicCredential identity');
  }
  const pqHash = sha256(proof.pqPubkey);
  const unsigned = buildIdentityProofV3Template({
    signerPubkey: signerHex,
    createdAt: classical.createdAt,
    ciphersuite: params.ciphersuite,
    signatureScheme: params.signatureScheme,
    mlsSignatureKey: params.mlsSignatureKey,
    pqPubkeyHash: pqHash,
  });
  verifyCommonProofAgainstTemplate(classical, unsigned);
  const tbs = buildAccountIdentityProofV3Tbs({
    signerPubkey: classical.signerPubkey,
    createdAt: classical.createdAt,
    ciphersuite: params.ciphersuite,
    signatureScheme: params.signatureScheme,
    mlsSignatureKey: params.mlsSignatureKey,
    pqPubkeyHash: pqHash,
  });
  let valid: boolean;
  try {
    valid = ml_dsa44.verify(proof.pqSignature, tbs, proof.pqPubkey, { context: V3_PQ_CONTEXT });
  } catch {
    valid = false;
  }
  if (!valid) throw new Error('v3 ML-DSA-44 proof signature is invalid');
  return { classicalProof: classical, pqPubkey: proof.pqPubkey };
}

// ── Leaf / KeyPackage app_data_dictionary helpers ─────────────────

function encodeAppComponentsList(ids: number[]): Uint8Array {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  return concatBytes(...sorted.map(u16be));
}

export function buildLeafIdentityDictionaryEntries(entries: Array<{
  componentId: number;
  data: Uint8Array;
}>): ComponentData[] {
  return [...entries].sort((a, b) => a.componentId - b.componentId);
}

export function makeLeafIdentityDictionary(entries: Array<{ componentId: number; data: Uint8Array }>): CustomExtension {
  return makeAppDataDictionaryExtension(buildLeafIdentityDictionaryEntries(entries));
}

export function readLeafAppDataDictionary(leaf: Pick<LeafNode, 'extensions'>): ComponentData[] {
  try {
    const dict = getAppDataDictionary(
      leaf.extensions as unknown as Parameters<typeof getAppDataDictionary>[0],
    );
    return dict ?? [];
  } catch {
    return [];
  }
}

export function readKeyPackageAppDataDictionary(kp: Pick<KeyPackage, 'extensions'>): ComponentData[] {
  try {
    const dict = getAppDataDictionary(
      kp.extensions as unknown as Parameters<typeof getAppDataDictionary>[0],
    );
    return dict ?? [];
  } catch {
    return [];
  }
}

export function makeMarmotV2GroupAppDataExtension(opts: {
  name: string;
  description: string;
  adminPubKey: string;
  nostrGroupId: Uint8Array;
  relays: string[];
  visibility?: 'open' | 'private';
}): CustomExtension {
  const required = [
    COMP_APP_COMPONENTS,
    COMP_PROFILE,
    COMP_ADMIN_POLICY,
    COMP_NOSTR_ROUTING,
    COMP_ACCOUNT_IDENTITY_PROOF_V2,
    COMP_LIFECYCLE,
  ];
  const entries: ComponentData[] = [
    { componentId: COMP_APP_COMPONENTS, data: encodeAppComponentsList(required) },
    { componentId: COMP_PROFILE, data: encodeGroupProfile(opts.name, opts.description) },
    { componentId: COMP_ADMIN_POLICY, data: encodeAdminPolicy([opts.adminPubKey]) },
    { componentId: COMP_NOSTR_ROUTING, data: encodeNostrRouting(opts.nostrGroupId, opts.relays) },
    { componentId: COMP_LIFECYCLE, data: encodeLifecycleActive() },
  ];
  if (opts.visibility) {
    // BCHNostr private groups use gift-wrapped kind 445 rumors. Kind 442
    // welcomes must keep an empty rumor tags array, so the visibility travels
    // in MLS-encrypted GroupInfo app data for the joining member to decode.
    entries.push({
      componentId: COMP_BCHNOSTR_VISIBILITY,
      data: new Uint8Array([opts.visibility === 'private' ? 1 : 0]),
    });
  }
  return makeLeafIdentityDictionary(entries);
}

export function readGroupAppDataDictionary(extensions: unknown): ComponentData[] {
  try {
    return getAppDataDictionary(extensions as Parameters<typeof getAppDataDictionary>[0]) ?? [];
  } catch {
    return [];
  }
}

function readQuicOpaque(data: Uint8Array, offset: number): { bytes: Uint8Array; next: number } | null {
  try {
    const len = decodeQuicVarint(data, offset);
    if (len.value > 4096 || len.next + len.value > data.length) return null;
    return { bytes: data.slice(len.next, len.next + len.value), next: len.next + len.value };
  } catch {
    return null;
  }
}

export function decodeGroupProfileComponent(data: Uint8Array): { name: string; description: string } | null {
  try {
    const name = readQuicOpaque(data, 0);
    if (!name) return null;
    const description = readQuicOpaque(data, name.next);
    if (!description || description.next !== data.length) return null;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return { name: decoder.decode(name.bytes), description: decoder.decode(description.bytes) };
  } catch {
    return null;
  }
}

export function decodeAdminPolicyComponent(data: Uint8Array): string[] | null {
  try {
    const len = decodeQuicVarint(data, 0);
    if (len.next + len.value !== data.length || len.value % 32 !== 0) return null;
    const admins: string[] = [];
    const seen = new Set<string>();
    for (let offset = len.next; offset < data.length; offset += 32) {
      const pubkey = bytesToHex(data.slice(offset, offset + 32));
      if (seen.has(pubkey)) return null;
      seen.add(pubkey);
      admins.push(pubkey);
    }
    return admins;
  } catch {
    return null;
  }
}

export function extractVisibilityFromGroupExtensions(extensions: unknown): 'open' | 'private' | null {
  const dict = readGroupAppDataDictionary(extensions);
  const entry = dict.find((item) => item.componentId === COMP_BCHNOSTR_VISIBILITY);
  if (!entry || entry.data.length !== 1) return null;
  if (entry.data[0] === 0) return 'open';
  if (entry.data[0] === 1) return 'private';
  return null;
}

export function makeAccountProofLeafDictionary(params: {
  v2Proof: Uint8Array;
  v3Proof?: Uint8Array;
}): CustomExtension {
  const supported = [COMP_ACCOUNT_IDENTITY_PROOF_V2, COMP_WELCOME_WRAP_KEY];
  if (params.v3Proof) supported.push(COMP_ACCOUNT_IDENTITY_PROOF_V3);
  const entries: ComponentData[] = [
    { componentId: COMP_APP_COMPONENTS, data: encodeAppComponentsList(supported) },
    { componentId: COMP_ACCOUNT_IDENTITY_PROOF_V2, data: params.v2Proof },
  ];
  if (params.v3Proof) entries.push({ componentId: COMP_ACCOUNT_IDENTITY_PROOF_V3, data: params.v3Proof });
  return makeLeafIdentityDictionary(entries);
}

export function verifyLeafMarmotV2Proofs(
  leaf: LeafNode,
  ciphersuite: number,
  signatureScheme: number,
): { hasV2: boolean; hasV3: boolean } {
  const pubkeyHex = credentialPublicKeyHex(leaf);
  if (!pubkeyHex) throw new Error('Leaf credential is not a Nostr pubkey');
  const dict = readLeafAppDataDictionary(leaf);
  const components = dict.find((entry) => entry.componentId === COMP_APP_COMPONENTS);
  const advertised = components ? decodeAppComponentsList(components.data) : [];
  const v2 = dict.find((entry) => entry.componentId === COMP_ACCOUNT_IDENTITY_PROOF_V2);
  const v3 = dict.find((entry) => entry.componentId === COMP_ACCOUNT_IDENTITY_PROOF_V3);
  if (advertised.includes(COMP_ACCOUNT_IDENTITY_PROOF_V2) && !v2) {
    throw new Error('Leaf advertises 0x8009 without the v2 identity proof');
  }
  if (advertised.includes(COMP_ACCOUNT_IDENTITY_PROOF_V3) && !v3) {
    throw new Error('Leaf advertises 0x8011 without the v3 identity proof');
  }
  if (v2) {
    verifyAccountIdentityProofV2({
      proofBytes: v2.data,
      expectedAccountPubkey: pubkeyHex,
      mlsSignatureKey: leaf.signaturePublicKey,
      ciphersuite,
      signatureScheme,
    });
  }
  if (v3) {
    verifyAccountIdentityProofV3({
      proofBytes: v3.data,
      expectedAccountPubkey: pubkeyHex,
      mlsSignatureKey: leaf.signaturePublicKey,
      ciphersuite,
      signatureScheme,
    });
  }
  return { hasV2: !!v2, hasV3: !!v3 };
}

function decodeAppComponentsList(data: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < data.length; i += 2) out.push((data[i] << 8) | data[i + 1]);
  return out;
}

function credentialPublicKeyHex(leaf: LeafNode): string | null {
  const cred = leaf.credential as { credentialType?: number; identity?: Uint8Array };
  if (cred.credentialType !== 1 || !cred.identity) return null;
  if (cred.identity.length === 32) return bytesToHex(cred.identity);
  if (cred.identity.length === 64) {
    const text = new TextDecoder().decode(cred.identity);
    return /^[0-9a-f]{64}$/i.test(text) ? text.toLowerCase() : null;
  }
  return null;
}

// ── 0x8004 Nostr routing component ────────────────────────────────

export interface MarmotNostrRouting {
  nostrGroupId: Uint8Array;
  relays: string[];
}

export function validateRelayUrl(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0 || new TextEncoder().encode(value).length > 512) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'wss:' || url.protocol === 'ws:')
      && !!url.hostname && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

function sortRelayBytes(relays: string[]): string[] {
  const enc = new TextEncoder();
  return [...relays].sort((a, b) => compareBytes(enc.encode(a), enc.encode(b)));
}

export function encodeNostrRoutingComponent(routing: MarmotNostrRouting): Uint8Array {
  if (routing.nostrGroupId.length !== 32) throw new Error('nostr_group_id must be 32 bytes');
  const relays = sortRelayBytes([...new Set(routing.relays.map((r) => r.trim()))]);
  if (relays.length === 0 || relays.length > 16) throw new Error('Routing relay list must contain 1-16 relays');
  if (!relays.every(validateRelayUrl)) throw new Error('Invalid relay URL in routing state');
  const encodedRelays = relays.map((relay) => {
    const bytes = new TextEncoder().encode(relay);
    return concatBytes(encodeQuicVarint(bytes.length), bytes);
  });
  const body = concatBytes(...encodedRelays);
  return concatBytes(routing.nostrGroupId, encodeQuicVarint(body.length), body);
}

export function decodeNostrRoutingComponent(data: Uint8Array): MarmotNostrRouting {
  if (data.length < 33) throw new Error('Routing component truncated');
  const nostrGroupId = data.slice(0, 32);
  let offset = 32;
  const len = decodeQuicVarint(data, offset);
  offset = len.next;
  const end = offset + len.value;
  if (end !== data.length) throw new Error('Routing component has trailing or truncated bytes');
  const relays: string[] = [];
  while (offset < end) {
    const itemLen = decodeQuicVarint(data, offset);
    offset = itemLen.next;
    if (itemLen.value < 1 || offset + itemLen.value > end) throw new Error('Routing component relay truncated');
    const relay = new TextDecoder().decode(data.slice(offset, offset + itemLen.value));
    offset += itemLen.value;
    if (!validateRelayUrl(relay)) throw new Error('Invalid relay URL in routing component');
    if (relays.includes(relay)) throw new Error('Duplicate relay in routing component');
    relays.push(relay);
  }
  if (relays.length === 0 || relays.length > 16) throw new Error('Routing component relay count out of range');
  for (let i = 1; i < relays.length; i++) {
    const prev = new TextEncoder().encode(relays[i - 1]);
    const curr = new TextEncoder().encode(relays[i]);
    if (compareBytes(prev, curr) >= 0) throw new Error('Routing relays are not sorted');
  }
  return { nostrGroupId, relays };
}

// ── Slots and 0x8014 wrap keys ───────────────────────────────────

const SLOT_PREFIX = new TextEncoder().encode('marmot-kp-slot-suite');
const SLOT_STORAGE_PREFIX = 'bchnostr:marmot:slot:';

/** derive_suite_slot(d_primary, ciphersuite) from foundation/key-packages.md. */
export function deriveSuiteSlot(dPrimary: Uint8Array, ciphersuite: number): Uint8Array {
  if (dPrimary.length !== 32) throw new Error('d_primary must be 32 bytes');
  return sha256(concatBytes(SLOT_PREFIX, dPrimary, u16be(ciphersuite)));
}

export function primaryDeviceSlot(pubkey: string): string {
  const key = `${SLOT_STORAGE_PREFIX}${pubkey.toLowerCase()}`;
  try {
    const saved = localStorage.getItem(key);
    if (saved && /^[0-9a-f]{64}$/.test(saved)) return saved;
  } catch { /* storage unavailable */ }
  const slot = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  try { localStorage.setItem(key, slot); } catch { /* ignore */ }
  return slot;
}

export async function generateWelcomeWrapKeypair(): Promise<{ publicKey: Uint8Array; secretKey: Uint8Array }> {
  const kem = new XWing();
  const pair = await kem.generateKeyPair();
  const publicKey = new Uint8Array(await kem.serializePublicKey(pair.publicKey));
  const secretKey = new Uint8Array(await kem.serializePrivateKey(pair.privateKey));
  validateMlKem768EncapsulationKey(publicKey);
  if (secretKey.length !== 32) throw new Error('Unexpected XWing private key length');
  return { publicKey, secretKey };
}

export function assertKeyPackageProofPlacement(keyPackage: KeyPackage): void {
  const dict = readKeyPackageAppDataDictionary(keyPackage);
  if (dict.some((entry) => entry.componentId === COMP_ACCOUNT_IDENTITY_PROOF_V2
    || entry.componentId === COMP_ACCOUNT_IDENTITY_PROOF_V3)) {
    throw new Error('Account identity proofs are only valid in the embedded LeafNode dictionary');
  }
}

export function encodeWelcomeWrapKeyComponent(publicKey: Uint8Array, kemId = HPKE_KEM_MLKEM768_X25519): Uint8Array {
  if (kemId !== HPKE_KEM_MLKEM768_X25519) throw new Error('Unsupported 0x8014 KEM');
  if (publicKey.length !== WELCOME_WRAP_KEY_LEN) throw new Error('0x647a wrap key must be 1216 bytes');
  return concatBytes(u16be(kemId), encodeQuicVarint(publicKey.length), publicKey);
}

function validateMlKem768EncapsulationKey(publicKey: Uint8Array): void {
  if (publicKey.length !== WELCOME_WRAP_KEY_LEN) throw new Error('Invalid MLKEM768-X25519 public key length');
  // ML-KEM-768 public key = 768 12-bit coefficients (1152 bytes) + 32-byte rho.
  for (let i = 0; i < 768; i++) {
    const bit = i * 12;
    const byte = bit >> 3;
    const shift = bit & 7;
    let value = publicKey[byte] | ((publicKey[byte + 1] ?? 0) << 8);
    if (shift > 4) value |= (publicKey[byte + 2] ?? 0) << 16;
    const coeff = (value >> shift) & 0x0fff;
    if (coeff >= 3329) throw new Error('ML-KEM-768 modulus check failed');
  }
  const x25519Key = publicKey.slice(-32);
  if (x25519Key.every((b) => b === 0)) throw new Error('Low-order X25519 wrap key');
  // Reject any X25519 public key producing the all-zero shared secret.
  try {
    const shared = x25519.getSharedSecret(new Uint8Array(32).fill(1), x25519Key);
    if (shared.every((b) => b === 0)) throw new Error('Low-order X25519 wrap key');
  } catch (err) {
    if (err instanceof Error && /Low-order/.test(err.message)) throw err;
    throw new Error('Invalid X25519 wrap key', { cause: err });
  }
}

export function decodeWelcomeWrapKeyComponent(data: Uint8Array): { kemId: number; publicKey: Uint8Array } {
  if (data.length < 4) throw new Error('0x8014 component truncated');
  const kemId = (data[0] << 8) | data[1];
  if (kemId !== HPKE_KEM_MLKEM768_X25519) throw new Error('Unsupported 0x8014 KEM id');
  const len = decodeQuicVarint(data, 2);
  if (len.value !== WELCOME_WRAP_KEY_LEN || len.next + len.value !== data.length) {
    throw new Error('Invalid 0x8014 component length');
  }
  const publicKey = data.slice(len.next);
  validateMlKem768EncapsulationKey(publicKey);
  return { kemId, publicKey };
}

export function extractWelcomeWrapKey(keyPackage: KeyPackage): { kemId: number; publicKey: Uint8Array } | null {
  const dict = readKeyPackageAppDataDictionary(keyPackage);
  const entry = dict.find((item) => item.componentId === COMP_WELCOME_WRAP_KEY);
  if (!entry) return null;
  return decodeWelcomeWrapKeyComponent(entry.data);
}

export function keyPackageHasWelcomeWrapKey(keyPackage: KeyPackage): boolean {
  const dict = readKeyPackageAppDataDictionary(keyPackage);
  const entry = dict.find((item) => item.componentId === COMP_WELCOME_WRAP_KEY);
  if (!entry) return false;
  try { decodeWelcomeWrapKeyComponent(entry.data); return true; } catch { return false; }
}

/**
 * Validate 0x8014 placement and fail closed when a KeyPackage advertises the
 * wrap key component but omits or corrupts it.
 */
export function validateAndExtractWelcomeWrapKey(keyPackage: KeyPackage): { kemId: number; publicKey: Uint8Array } | null {
  const leafDict = readLeafAppDataDictionary(keyPackage.leafNode);
  const appComponents = leafDict.find((entry) => entry.componentId === COMP_APP_COMPONENTS);
  const advertised = appComponents ? decodeAppComponentsList(appComponents.data) : [];
  const outerDict = readKeyPackageAppDataDictionary(keyPackage);
  const outerEntry = outerDict.find((entry) => entry.componentId === COMP_WELCOME_WRAP_KEY);
  if (!outerEntry) {
    if (advertised.includes(COMP_WELCOME_WRAP_KEY)) {
      throw new Error('KeyPackage advertises 0x8014 without a wrap key component');
    }
    return null;
  }
  const wrap = decodeWelcomeWrapKeyComponent(outerEntry.data);
  if (!advertised.includes(COMP_WELCOME_WRAP_KEY)) {
    throw new Error('KeyPackage carries 0x8014 without advertising it');
  }
  return wrap;
}

/** Extract 0x8014 capability advertisement from a leaf's app_components list. */
export function leafAdvertisesComponent(leaf: LeafNode, componentId: number): boolean {
  const dict = readLeafAppDataDictionary(leaf);
  const comps = dict.find((entry) => entry.componentId === COMP_APP_COMPONENTS);
  return !!comps && decodeAppComponentsList(comps.data).includes(componentId);
}

/** Extract 0x8004 routing from a GroupContext's app_data_dictionary extension. */
export function extractRoutingFromGroupExtensions(extensions: unknown): MarmotNostrRouting | null {
  try {
    const dict = getAppDataDictionary(extensions as Parameters<typeof getAppDataDictionary>[0]);
    const entry = dict?.find((item) => item.componentId === COMP_NOSTR_ROUTING);
    if (!entry) return null;
    return decodeNostrRoutingComponent(entry.data);
  } catch {
    return null;
  }
}

// ── Kind 442 post-quantum Welcome (MarmotPqWelcomeV1) ──────────────

export class PqWelcomeError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PqWelcomeError';
  }
}

function copyArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  // XWing's importKey expects a plain ArrayBuffer, not a SharedArrayBuffer view.
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

export function buildPqWelcomeHpkeInfo(params: {
  kemId: number;
  deliveryKind: 1 | 2;
  recipientPubkey: Uint8Array;
  wrapPubkey: Uint8Array;
  keyPackageRef: Uint8Array;
}): Uint8Array {
  if (params.kemId !== HPKE_KEM_MLKEM768_X25519) throw new Error('Unsupported PQ welcome KEM');
  if (params.recipientPubkey.length !== 32) throw new Error('Recipient pubkey must be 32 bytes');
  if (params.wrapPubkey.length !== WELCOME_WRAP_KEY_LEN) throw new Error('Wrap pubkey must be 1216 bytes');
  if (params.keyPackageRef.length !== 32 && params.keyPackageRef.length !== 48) throw new Error('KeyPackageRef must be 32 or 48 bytes');
  if (params.deliveryKind !== 1 && params.deliveryKind !== 2) throw new Error('Invalid delivery kind');
  return concatBytes(
    new TextEncoder().encode('marmot-pq-welcome-v1'),
    new Uint8Array([0x01]),
    u16be(params.kemId),
    new Uint8Array([params.deliveryKind]),
    params.recipientPubkey,
    sha256(params.wrapPubkey),
    sha256(params.keyPackageRef),
  );
}

export function encodeMarmotPqWelcomePayload(mlsWelcomeBytes: Uint8Array): Uint8Array {
  if (mlsWelcomeBytes.length < 1) throw new Error('MLS welcome bytes are empty');
  return concatBytes(encodeQuicVarint(mlsWelcomeBytes.length), mlsWelcomeBytes, new Uint8Array([0]));
}

export function encodePaddedPqWelcomePlain(payloadBytes: Uint8Array): Uint8Array {
  if (payloadBytes.length < 3) throw new Error('PQ welcome payload too short');
  const padded = marmotPaddedLen(payloadBytes.length);
  return concatBytes(u32be(payloadBytes.length), payloadBytes, new Uint8Array(padded - payloadBytes.length));
}

function decodePaddedPqWelcomePlain(plain: Uint8Array): Uint8Array {
  if (plain.length < 36) throw new Error('PQ welcome plaintext too short');
  const length = ((plain[0] << 24) | (plain[1] << 16) | (plain[2] << 8) | plain[3]) >>> 0;
  if (length < 3 || length > plain.length - 4) throw new Error('Invalid PQ welcome padded length');
  if (plain.length !== 4 + marmotPaddedLen(length)) throw new Error('PQ welcome padding length mismatch');
  for (let i = 4 + length; i < plain.length; i++) {
    if (plain[i] !== 0) throw new Error('PQ welcome padding is not zero');
  }
  return plain.slice(4, 4 + length);
}

function decodeMarmotPqWelcomePayload(payload: Uint8Array): { mlsWelcomeBytes: Uint8Array; hasRatchetTree: boolean } {
  const len = decodeQuicVarint(payload, 0);
  if (len.value < 1 || len.next + len.value >= payload.length) throw new Error('PQ welcome MLS welcome length invalid');
  const welcomeEnd = len.next + len.value;
  const mlsWelcomeBytes = payload.slice(len.next, welcomeEnd);
  const flag = payload[welcomeEnd];
  if (flag !== 0 && flag !== 1) throw new Error('Invalid has_ratchet_tree flag');
  if (welcomeEnd + 1 !== payload.length) throw new Error('PQ welcome payload has trailing bytes');
  return { mlsWelcomeBytes, hasRatchetTree: flag === 1 };
}

const hpkeSuite = new CipherSuite({
  kem: new XWing(),
  kdf: new HkdfSha384(),
  aead: new Chacha20Poly1305(),
});

export interface PqWelcomeEncryptInput {
  mlsWelcomeBytes: Uint8Array;
  recipientPubkey: Uint8Array;
  wrapPubkey: Uint8Array;
  keyPackageRef: Uint8Array;
  deliveryKind?: 1 | 2;
}

export async function encryptMarmotPqWelcomeV1(input: PqWelcomeEncryptInput): Promise<{
  welcomeV1: Uint8Array;
  info: Uint8Array;
  plain: Uint8Array;
}> {
  validateMlKem768EncapsulationKey(input.wrapPubkey);
  const deliveryKind = input.deliveryKind ?? 1;
  const payload = encodeMarmotPqWelcomePayload(input.mlsWelcomeBytes);
  const plain = encodePaddedPqWelcomePlain(payload);
  const info = buildPqWelcomeHpkeInfo({
    kemId: HPKE_KEM_MLKEM768_X25519,
    deliveryKind,
    recipientPubkey: input.recipientPubkey,
    wrapPubkey: input.wrapPubkey,
    keyPackageRef: input.keyPackageRef,
  });
  const kem = new XWing();
  const recipientKey = await kem.importKey('raw', copyArrayBuffer(input.wrapPubkey), true);
  const sender = await hpkeSuite.createSenderContext({ recipientPublicKey: recipientKey, info });
  const enc = new Uint8Array(sender.enc);
  const ciphertext = new Uint8Array(await sender.seal(plain));
  if (enc.length !== WELCOME_WRAP_ENC_LEN) throw new Error('Unexpected HPKE encapsulated key length');
  const welcomeV1 = concatBytes(
    new Uint8Array([0x01]),
    u16be(HPKE_KEM_MLKEM768_X25519),
    enc,
    ciphertext,
  );
  return { welcomeV1, info, plain };
}

export interface PqWelcomeDecryptInput {
  welcomeV1: Uint8Array;
  wrapSecret: Uint8Array;
  wrapPubkey: Uint8Array;
  recipientPubkey: Uint8Array;
  keyPackageRef: Uint8Array;
  deliveryKind?: 1 | 2;
}

export async function decryptMarmotPqWelcomeV1(input: PqWelcomeDecryptInput): Promise<{
  mlsWelcomeBytes: Uint8Array;
  hasRatchetTree: boolean;
}> {
  const bytes = input.welcomeV1;
  if (bytes.length < 3 + WELCOME_WRAP_ENC_LEN + 52) throw new PqWelcomeError('MarmotPqWelcomeV1 too short');
  if (bytes[0] !== 0x01) throw new PqWelcomeError('Unsupported MarmotPqWelcomeV1 version');
  const kemId = (bytes[1] << 8) | bytes[2];
  if (kemId !== HPKE_KEM_MLKEM768_X25519) throw new PqWelcomeError('Unsupported MarmotPqWelcomeV1 KEM');
  const enc = bytes.slice(3, 3 + WELCOME_WRAP_ENC_LEN);
  const ciphertext = bytes.slice(3 + WELCOME_WRAP_ENC_LEN);
  const info = buildPqWelcomeHpkeInfo({
    kemId,
    deliveryKind: input.deliveryKind ?? 1,
    recipientPubkey: input.recipientPubkey,
    wrapPubkey: input.wrapPubkey,
    keyPackageRef: input.keyPackageRef,
  });
  try {
    const kem = new XWing();
    const privateKey = await kem.importKey('raw', copyArrayBuffer(input.wrapSecret), false);
    const recipient = await hpkeSuite.createRecipientContext({ recipientKey: privateKey, enc, info });
    const plain = new Uint8Array(await recipient.open(ciphertext));
    const payload = decodePaddedPqWelcomePlain(plain);
    const decoded = decodeMarmotPqWelcomePayload(payload);
    return { mlsWelcomeBytes: decoded.mlsWelcomeBytes, hasRatchetTree: decoded.hasRatchetTree };
  } catch (err) {
    if (err instanceof PqWelcomeError) throw err;
    throw new PqWelcomeError(err instanceof Error ? err.message : 'Could not open PQ welcome');
  }
}

// ── NIP-59 gift wrap for kind 442 ────────────────────────────────

const TWO_DAYS = 2 * 24 * 60 * 60;
function randomPastSec(): number {
  return Math.floor(Date.now() / 1000) - Math.floor(Math.random() * TWO_DAYS);
}

function nip44EncryptRaw(secret: Uint8Array, recipientPubkey: string, plaintext: string): string {
  const key = nip44.v2.utils.getConversationKey(secret, recipientPubkey);
  return nip44.v2.encrypt(plaintext, key);
}

export function buildPqWelcomeRumor(params: {
  welcomeV1: Uint8Array;
  sealPubkeyHex: string;
  createdAt?: number;
}): { id: string; pubkey: string; created_at: number; kind: 442; tags: string[][]; content: string } {
  const pubkey = params.sealPubkeyHex.toLowerCase();
  const created_at = params.createdAt ?? randomPastSec();
  const content = bytesToBase64(params.welcomeV1);
  const unsigned: UnsignedEvent = {
    pubkey,
    created_at,
    kind: KIND_PQ_WELCOME,
    tags: [],
    content,
  };
  return { id: getEventHash(unsigned), ...unsigned, kind: KIND_PQ_WELCOME, tags: [] };
}

export function createPqWelcomeGiftWrap(params: {
  recipientPubkey: string;
  welcomeV1: Uint8Array;
  createdAt?: number;
}): Event {
  const recipient = params.recipientPubkey.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(recipient)) throw new Error('Recipient pubkey must be lowercase hex');
  const e1 = generateSecretKey();
  let e2 = generateSecretKey();
  while (getPublicKey(e1) === getPublicKey(e2)) e2 = generateSecretKey();
  const e2Pub = getPublicKey(e2);
  const rumor = buildPqWelcomeRumor({
    welcomeV1: params.welcomeV1,
    sealPubkeyHex: e2Pub,
    createdAt: params.createdAt !== undefined ? params.createdAt - 10 : undefined,
  });
  const sealContent = nip44EncryptRaw(e2, recipient, JSON.stringify(rumor));
  const seal = finalizeEvent({
    kind: 13,
    created_at: params.createdAt !== undefined ? params.createdAt - 20 : randomPastSec(),
    tags: [],
    content: sealContent,
  }, e2);
  const wrapContent = nip44EncryptRaw(e1, recipient, JSON.stringify(seal));
  return finalizeEvent({
    kind: 1059,
    created_at: params.createdAt !== undefined ? params.createdAt - 30 : randomPastSec(),
    tags: [['p', recipient]],
    content: wrapContent,
  }, e1);
}

export interface UnwrappedPqWelcomeGift {
  welcomeV1: Uint8Array;
  sealPubkey: string;
  rumorId: string;
  createdAt: number;
}

export async function unwrapPqWelcomeGiftWrap(params: {
  wrap: Event;
  recipientPubkey: string;
  signer: Pick<Nip44Signer, 'nip44'>;
}): Promise<UnwrappedPqWelcomeGift> {
  const wrap = params.wrap;
  const recipient = params.recipientPubkey.toLowerCase();
  if (wrap.kind !== 1059 || !verifyEvent(wrap)) throw new PqWelcomeError('Invalid kind 1059 gift wrap');
  if (wrap.tags.length !== 1 || wrap.tags[0].length !== 2 || wrap.tags[0][0] !== 'p' || wrap.tags[0][1] !== recipient) {
    throw new PqWelcomeError('Gift wrap must carry exactly one p tag for the recipient');
  }
  let sealObj: unknown;
  try {
    sealObj = JSON.parse(await params.signer.nip44.decrypt(wrap.pubkey, wrap.content));
  } catch (err) {
    throw new PqWelcomeError('Could not decrypt kind 1059 wrap', { cause: err });
  }
  if (!sealObj || typeof sealObj !== 'object' || Array.isArray(sealObj)) throw new PqWelcomeError('Seal is not an object');
  const seal = sealObj as Event;
  if (seal.kind !== 13 || !verifyEvent(seal)) throw new PqWelcomeError('Invalid kind 13 seal');
  if (seal.tags.length !== 0) throw new PqWelcomeError('Kind 13 seal must have no tags');
  if (seal.pubkey === wrap.pubkey || seal.pubkey === recipient) {
    throw new PqWelcomeError('Kind 13 seal must use a distinct ephemeral signer');
  }
  let rumorObj: unknown;
  try {
    rumorObj = JSON.parse(await params.signer.nip44.decrypt(seal.pubkey, seal.content));
  } catch (err) {
    throw new PqWelcomeError('Could not decrypt kind 13 seal', { cause: err });
  }
  if (!rumorObj || typeof rumorObj !== 'object' || Array.isArray(rumorObj)) throw new PqWelcomeError('Welcome rumor is not an object');
  const rumor = rumorObj as Record<string, unknown>;
  if (rumor.kind !== 442) throw new PqWelcomeError('Inner rumor is not kind 442');
  if ('sig' in rumor) throw new PqWelcomeError('Kind 442 rumor must be unsigned');
  if (rumor.pubkey !== seal.pubkey) throw new PqWelcomeError('Kind 442 pubkey must equal seal pubkey');
  if (!Array.isArray(rumor.tags) || rumor.tags.length !== 0) throw new PqWelcomeError('Kind 442 rumor tags must be empty');
  if (typeof rumor.content !== 'string') throw new PqWelcomeError('Kind 442 rumor content is not a string');
  if (typeof rumor.created_at !== 'number' || typeof rumor.id !== 'string') throw new PqWelcomeError('Kind 442 rumor fields invalid');
  const expectedId = getEventHash({
    pubkey: seal.pubkey,
    created_at: rumor.created_at,
    kind: 442,
    tags: [],
    content: rumor.content,
  });
  if (rumor.id !== expectedId) throw new PqWelcomeError('Kind 442 rumor id does not match');
  let welcomeV1: Uint8Array;
  try {
    welcomeV1 = base64ToBytes(rumor.content);
  } catch {
    throw new PqWelcomeError('Kind 442 content is not valid base64');
  }
  if (welcomeV1.length < 3 + WELCOME_WRAP_ENC_LEN + 52) throw new PqWelcomeError('MarmotPqWelcomeV1 too short');
  return { welcomeV1, sealPubkey: seal.pubkey, rumorId: rumor.id, createdAt: rumor.created_at };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('Invalid standard base64');
  }
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function pqWelcomeSignerFromWindow(): Pick<Nip44Signer, 'nip44'> | null {
  const signer = (window as unknown as { nostr?: Partial<Nip44Signer> }).nostr;
  if (!signer?.nip44?.decrypt || !signer.nip44.encrypt) return null;
  return signer as Pick<Nip44Signer, 'nip44'>;
}

// Re-exported for tests/typing convenience.
export const MARMOT_PQ_CONTEXT = V3_PQ_CONTEXT;
export const __test = { u16be, u32be, u64be, concatBytes, equalBytes, ed25519 };
