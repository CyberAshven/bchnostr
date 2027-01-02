// MLS group chat (Marmot / NIP-EE) for BCHNostr.
//
// Uses the same browser MLS engine as OPTN Wallet: the vendored ts-mls fork
// with Marmot extensions, NIP-EE event kinds (443 / 30443, 444, 445), and
// kind 9 application payloads. Group state and MLS key packages live in
// localStorage under the same local security model as nsec and tip-wallet
// keys. Identity-signed events go through window.nostr (nsec, NIP-07, NIP-46
// or WizardConnect); kind 445 events use a fresh ephemeral key.
//
// The native Rust MDK crate used by OPTN's desktop host is not usable in the
// browser without a WASM storage/signing/relay boundary, so this module takes
// the browser engine OPTN runs in its own renderer.

import {
  appDataUpdateProposalType,
  clientStateDecoder,
  clientStateEncoder,
  createApplicationMessage,
  createCommit,
  createGroup,
  createSelfRemoveProposal,
  decode,
  defaultAppDataUpdateCallback,
  defaultCapabilities,
  defaultCredentialTypes,
  defaultKeyRetentionConfig,
  defaultLifetime,
  defaultLifetimeConfig,
  defaultPaddingConfig,
  defaultProposalTypes,
  encode,
  generateKeyPackageWithKey,
  getCiphersuiteImpl,
  getGroupMembers,
  joinGroup,
  keyPackageDecoder,
  keyPackageEncoder,
  makeCustomExtension,
  makeKeyPackageRef,
  mlsExporter,
  mlsMessageDecoder,
  mlsMessageEncoder,
  nodeTypes,
  privateKeyPackageDecoder,
  privateKeyPackageEncoder,
  processMessage,
  protocolVersions,
  selfRemoveProposalType,
  type AuthenticationService,
  type IncomingMessageCallback,
  wireformats,
  type ClientState,
  type CiphersuiteImpl,
  type KeyPackage,
  type KeyPackageEqualityConfig,
  type MlsContext,
  type MlsMessage,
  type PrivateKeyPackage,
} from 'ts-mls';
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  verifyEvent,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools';
import { SimplePool } from 'nostr-tools';
import { decrypt as nip44Decrypt, encrypt as nip44Encrypt, getConversationKey } from 'nostr-tools/nip44';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { getReadRelays, getRelays } from '../../hooks/useNostrPublish';
import { isRelayAllowed } from '../relayPolicy';
import { giftWrap, unwrapGift, type Nip44Signer, type Rumor } from '../giftwrap';
import { createNip17GiftWraps, NIP17_DISCOVERY_RELAYS } from '../nip17';
import {
  ACCOUNT_IDENTITY_PROOF_EXT,
  buildAccountIdentityProofExtensionWithSigner,
  hasAccountIdentityProof,
  mlsSignatureScheme,
  verifyPeerLeafAccountIdentityProof,
} from './identityProof';
import {
  buildAccountIdentityProofV2,
  buildAccountIdentityProofV3,
  makeAccountProofLeafDictionary,
  makeLeafIdentityDictionary,
  encodeWelcomeWrapKeyComponent,
  generateWelcomeWrapKeypair,
  validateAndExtractWelcomeWrapKey,
  assertKeyPackageProofPlacement,
  verifyLeafMarmotV2Proofs,
  extractWelcomeWrapKey,
  primaryDeviceSlot,
  makeMarmotV2GroupAppDataExtension,
  extractRoutingFromGroupExtensions,
  decodeGroupProfileComponent,
  decodeAdminPolicyComponent,
  decodeNostrRoutingComponent,
  extractVisibilityFromGroupExtensions,
  readGroupAppDataDictionary,
  readLeafAppDataDictionary,
  keyPackageHasWelcomeWrapKey,
  COMP_ACCOUNT_IDENTITY_PROOF_V2,
  COMP_PROFILE,
  COMP_ADMIN_POLICY,
  COMP_NOSTR_ROUTING,
  COMP_BCHNOSTR_VISIBILITY,
  encryptMarmotPqWelcomeV1,
  decryptMarmotPqWelcomeV1,
  createPqWelcomeGiftWrap,
  unwrapPqWelcomeGiftWrap,
  pqWelcomeSignerFromWindow,
  COMP_LAST_RESORT,
  COMP_WELCOME_WRAP_KEY,
  KIND_PQ_WELCOME,
  WELCOME_WRAP_KEY_LEN,
} from './marmotV2';
import { signRelayAuthTemplate } from '../relayAuth';
import { encodeNostrGroupData, decodeNostrGroupData, MARMOT_GROUP_DATA_EXT } from './groupData';
import {
  APP_DATA_DICTIONARY_EXT,
  LAST_RESORT_EXT,
} from './marmot';

export const KIND_KEY_PACKAGE_LEGACY = 443;
export const KIND_KEY_PACKAGE = 30443;
export const KIND_KEY_PACKAGE_RELAYS = 10051;
export const KIND_WELCOME = 444;
export const KIND_PQ_WELCOME_RUMOR = KIND_PQ_WELCOME;
export const KIND_GROUP_EVENT = 445;
export const KIND_CHAT = 9;
export const KIND_FILE = 15;
export const KIND_PAYTACA_ENVELOPE = 30078;
export const MLS_KIND_APP = 30117;
export const MLS_KIND_COMMIT = 30118;
export const MLS_KIND_WELCOME = 30119;
export const PAYTACA_MLS_KEY_PACKAGE_D = 'paytaca:mls-key-package';
export const PAYTACA_MLS_KEY_PACKAGE_ALT_D = 'paytaca:mls-kp';
export const PAYTACA_MLS_MSG_D_PREFIX = 'paytaca:mls-msg';

export type MlsWire = 'nip-ee' | 'paytaca';

export type MlsVisibility = 'private' | 'open';

/** NIP-17 suggests another scheme above ~10; private groups wrap each member. */
export const PRIVATE_MLS_MAX_MEMBERS = 8;

const CIPHERSUITE = 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519' as const;
const CIPHERSUITE_ID = '0x0001';
const CIPHERSUITE_NUMBER = 0x0001;
const KEY_PACKAGE_LIFETIME = 7 * 24 * 60 * 60;
const STORAGE_PREFIX = 'bchnostr:mls:';

export interface MlsGroupRecord {
  nostrGroupIdHex: string;
  mlsGroupIdHex: string;
  name: string;
  description: string;
  relays: string[];
  adminPubKeys: string[];
  memberPubKeys: string[];
  ownerPubKey: string;
  visibility: MlsVisibility;
  roomId: string;
  wire: MlsWire;
  paytacaDual: boolean;
  preferNip44Exporter: boolean;
  createdAt: number;
  lastCommitAt?: number;
}

export interface MlsChatMessage {
  id: string;
  nostrGroupIdHex: string;
  from: string;
  text: string;
  kind: number;
  at: number;
  mine: boolean;
}

export interface MlsSessionCallbacks {
  onMessage?: (message: MlsChatMessage) => void;
  onGroupsChanged?: (groups: MlsGroupRecord[]) => void;
  onError?: (error: Error) => void;
}

interface NostrSignerLike {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEvent & { id?: string }): Promise<Event>;
  signSchnorrDigest?: (digest: Uint8Array) => Promise<Uint8Array>;
}

interface KeyPackageBundle {
  publicPackage: KeyPackage;
  privatePackage: PrivateKeyPackage;
  /** 0x8014 MLKEM768-X25519 welcome-wrap keypair, per KeyPackage. */
  wrapSk?: Uint8Array;
  wrapPk?: Uint8Array;
}

function getOptionalSigner(): NostrSignerLike | null {
  return (window as unknown as { nostr?: NostrSignerLike }).nostr ?? null;
}

function getSigner(): NostrSignerLike {
  const signer = getOptionalSigner();
  if (!signer) throw new Error('No Nostr signer available');
  return signer;
}

async function signTemplate(
  template: Pick<UnsignedEvent, 'kind' | 'created_at' | 'tags' | 'content'>,
): Promise<Event> {
  const signer = getSigner();
  const pubkey = await signer.getPublicKey();
  const unsigned: UnsignedEvent = { ...template, pubkey };
  const id = getEventHash(unsigned);
  return signer.signEvent({ ...unsigned, id });
}

async function wrapPrivateRumor(
  rumor: Rumor,
  recipients: string[],
): Promise<Event[]> {
  if (recipients.length === 0) return [];
  const signer = getSigner() as unknown as Nip44Signer;
  if (!signer.nip44?.encrypt || !signer.nip44?.decrypt) {
    throw new Error('This signer does not support NIP-44 encryption required for private MLS groups.');
  }
  return createNip17GiftWraps(rumor, signer, recipients, { includeSelfTag: false });
}

/** Private MLS rumor: unsigned kind 445 carrying raw MLS bytes, wrapped per member. */
export function unsignedMlsRumor(
  senderPubKey: string,
  nostrGroupIdHex: string,
  mlsMsg: MlsMessage,
): Rumor {
  const base: UnsignedEvent = {
    kind: KIND_GROUP_EVENT,
    pubkey: senderPubKey,
    created_at: Math.floor(Date.now() / 1000),
    content: bytesToHex(encodeMlsBytes(mlsMsg)),
    tags: [['h', nostrGroupIdHex]],
  };
  return { ...base, id: getEventHash(base) };
}

export function assertPrivateGroupCapacity(memberPubKeys: string[], invitees: string[]): void {
  const members = new Set(memberPubKeys.map((pk) => pk.toLowerCase()));
  for (const invitee of invitees) {
    const normalized = invitee.toLowerCase();
    if (normalized) members.add(normalized);
  }
  if (members.size > PRIVATE_MLS_MAX_MEMBERS) {
    throw new Error(
      `Private groups are capped at ${PRIVATE_MLS_MAX_MEMBERS} members. Create an open MLS group for more.`,
    );
  }
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64ToBytes(str: string): Uint8Array {
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function random32(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

function sameSigKey(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
}

function credentialPubkeyHex(credential: unknown): string | null {
  if (!credential || typeof credential !== 'object') return null;
  const c = credential as { credentialType?: number; identity?: Uint8Array };
  if (c.credentialType !== defaultCredentialTypes.basic || !c.identity) return null;
  if (c.identity.length === 32) return bytesToHex(c.identity);
  if (c.identity.length === 64) {
    const text = new TextDecoder().decode(c.identity);
    if (/^[0-9a-f]{64}$/i.test(text)) return text.toLowerCase();
  }
  return null;
}

const extraDeviceKeyPackageEquality: KeyPackageEqualityConfig = {
  compareKeyPackages(a: KeyPackage, b: KeyPackage) {
    return sameSigKey(a.leafNode.signaturePublicKey, b.leafNode.signaturePublicKey);
  },
  compareKeyPackageToLeafNode(a: KeyPackage, b: { signaturePublicKey: Uint8Array }) {
    return sameSigKey(a.leafNode.signaturePublicKey, b.signaturePublicKey);
  },
};

const restoredClientConfig = {
  keyRetentionConfig: defaultKeyRetentionConfig,
  lifetimeConfig: defaultLifetimeConfig,
  keyPackageEqualityConfig: extraDeviceKeyPackageEquality,
  paddingConfig: defaultPaddingConfig,
  appDataUpdateCallback: defaultAppDataUpdateCallback,
};

const bchnostrAuthService: AuthenticationService = {
  async validateCredential(credential) {
    return credentialPubkeyHex(credential) !== null;
  },
};

export function mlsContext(impl: CiphersuiteImpl): MlsContext {
  return {
    cipherSuite: impl,
    authService: bchnostrAuthService,
    clientConfig: restoredClientConfig,
  };
}

export async function ensureMlsCrypto(): Promise<{ impl: CiphersuiteImpl }> {
  return { impl: await getCiphersuiteImpl(CIPHERSUITE) };
}

// ── Relay pool with NIP-42 AUTH ────────────────────────────────────

type RelayPoolKind = 'group' | 'inbox' | 'keyPackage';
const pools: Partial<Record<RelayPoolKind, SimplePool>> = {};

function getPool(kind: RelayPoolKind = 'group'): SimplePool {
  let selected = pools[kind];
  if (!selected) {
    selected = new SimplePool();
    selected.automaticallyAuth = () => signRelayAuthTemplate;
    pools[kind] = selected;
  }
  return selected;
}

function queryAuthParams(maxWait = 6000): Parameters<SimplePool['querySync']>[2] {
  return { maxWait, onauth: signRelayAuthTemplate } as unknown as Parameters<SimplePool['querySync']>[2];
}

function allowedRelays(extra: string[] = []): string[] {
  const all = [...getReadRelays(), ...getRelays(), ...NIP17_DISCOVERY_RELAYS, ...extra];
  return [...new Set(all)].filter(
    (url) => typeof url === 'string' && url.startsWith('wss://') && isRelayAllowed(url),
  );
}

async function publishEvents(relays: string[], events: Event[], poolKind: RelayPoolKind = 'group'): Promise<void> {
  if (events.length === 0) return;
  const targets = allowedRelays(relays);
  if (targets.length === 0) throw new Error('No allowed relays for MLS');
  const results = await Promise.allSettled(
    events.flatMap((event) => getPool(poolKind).publish(targets, event, { onauth: signRelayAuthTemplate })),
  );
  const accepted = results.filter((result) => result.status === 'fulfilled').length;
  if (accepted === 0) throw new Error('No relay accepted the MLS event');
}

// ── Storage ───────────────────────────────────────────────────────

const stateCache = new Map<string, ClientState>();
const keyPackageCache = new Map<string, KeyPackageBundle>();

const indexKey = (pubkey: string) => `${STORAGE_PREFIX}index:${pubkey}`;
const stateKey = (pubkey: string, group: string) => `${STORAGE_PREFIX}state:${pubkey}:${group}`;
const keyPackageKey = (pubkey: string) => `${STORAGE_PREFIX}kp:${pubkey}`;
const keyPackagePublishedKey = (pubkey: string) => `${STORAGE_PREFIX}kp-published:${pubkey}`;
const keyPackageArchiveKey = (pubkey: string) => `${STORAGE_PREFIX}kp-archive:${pubkey}`;
const MAX_ARCHIVED_KEY_PACKAGES = 4;
const processedKey = (pubkey: string) => `${STORAGE_PREFIX}processed:${pubkey}`;
const cacheKey = (pubkey: string, group: string) => `${pubkey}:${group}`;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

function loadIndexSync(pubkey: string): MlsGroupRecord[] {
  const raw = readJson<unknown>(indexKey(pubkey), []);
  if (!Array.isArray(raw)) return [];
  const records: MlsGroupRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Partial<MlsGroupRecord>;
    if (typeof r.nostrGroupIdHex !== 'string' || typeof r.mlsGroupIdHex !== 'string') continue;
    records.push({
      nostrGroupIdHex: r.nostrGroupIdHex,
      mlsGroupIdHex: r.mlsGroupIdHex,
      name: typeof r.name === 'string' && r.name ? r.name : 'MLS Group',
      description: typeof r.description === 'string' ? r.description : '',
      relays: Array.isArray(r.relays) ? r.relays.filter((u): u is string => typeof u === 'string') : [],
      adminPubKeys: Array.isArray(r.adminPubKeys) ? r.adminPubKeys.filter((u): u is string => typeof u === 'string') : [],
      memberPubKeys: Array.isArray(r.memberPubKeys) ? r.memberPubKeys.filter((u): u is string => typeof u === 'string') : [pubkey],
      ownerPubKey: pubkey,
      visibility: r.visibility === 'private' ? 'private' : 'open',
      roomId: typeof r.roomId === 'string' && r.roomId ? r.roomId : r.nostrGroupIdHex,
      wire: r.wire === 'paytaca' ? 'paytaca' : 'nip-ee',
      paytacaDual: Boolean(r.paytacaDual),
      preferNip44Exporter: Boolean(r.preferNip44Exporter) || Boolean(r.paytacaDual) || r.wire === 'paytaca',
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : Math.floor(Date.now() / 1000),
      lastCommitAt: typeof r.lastCommitAt === 'number' ? r.lastCommitAt : undefined,
    });
  }
  return records;
}

function saveIndexSync(pubkey: string, records: MlsGroupRecord[]): void {
  writeJson(indexKey(pubkey), records);
}

export async function loadMlsGroups(pubkey: string): Promise<MlsGroupRecord[]> {
  return loadIndexSync(pubkey);
}

function rememberGroup(pubkey: string, record: MlsGroupRecord): void {
  const records = loadIndexSync(pubkey);
  const index = records.findIndex((r) => r.nostrGroupIdHex === record.nostrGroupIdHex);
  if (index >= 0) records[index] = record;
  else records.unshift(record);
  saveIndexSync(pubkey, records);
}

function forgetGroupRecord(pubkey: string, nostrGroupIdHex: string): void {
  saveIndexSync(
    pubkey,
    loadIndexSync(pubkey).filter((r) => r.nostrGroupIdHex !== nostrGroupIdHex),
  );
}

function findGroup(pubkey: string, nostrGroupIdHex: string): MlsGroupRecord | null {
  return loadIndexSync(pubkey).find((r) => r.nostrGroupIdHex === nostrGroupIdHex) ?? null;
}

function saveState(pubkey: string, nostrGroupIdHex: string, state: ClientState): void {
  stateCache.set(cacheKey(pubkey, nostrGroupIdHex), state);
  rememberExporterSecret(pubkey, nostrGroupIdHex, state);
  try {
    const bytes = encode(clientStateEncoder, state);
    localStorage.setItem(stateKey(pubkey, nostrGroupIdHex), bytesToB64(bytes));
  } catch {
    /* encoder may reject a live ClientState extra field; memory still holds it */
  }
}

function loadState(pubkey: string, nostrGroupIdHex: string): ClientState | null {
  const cached = stateCache.get(cacheKey(pubkey, nostrGroupIdHex));
  if (cached) return cached;
  try {
    const raw = localStorage.getItem(stateKey(pubkey, nostrGroupIdHex));
    if (!raw) return null;
    const decoded = decode(clientStateDecoder, b64ToBytes(raw));
    if (!decoded) return null;
    const state = {
      ...decoded,
      clientConfig: restoredClientConfig,
    } as ClientState;
    stateCache.set(cacheKey(pubkey, nostrGroupIdHex), state);
    return state;
  } catch {
    return null;
  }
}

function deleteState(pubkey: string, nostrGroupIdHex: string): void {
  stateCache.delete(cacheKey(pubkey, nostrGroupIdHex));
  try {
    localStorage.removeItem(stateKey(pubkey, nostrGroupIdHex));
  } catch {
    /* ignore */
  }
}

function loadProcessed(pubkey: string): Set<string> {
  const raw = readJson<unknown>(processedKey(pubkey), []);
  return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);
}

function markProcessed(pubkey: string, id: string): void {
  const seen = loadProcessed(pubkey);
  if (seen.has(id)) return;
  seen.add(id);
  const trimmed = [...seen].slice(-1000);
  writeJson(processedKey(pubkey), trimmed);
}

const exporterHistoryKey = (pubkey: string, group: string) => `${STORAGE_PREFIX}exporters:${pubkey}:${group}`;

function rememberExporterSecret(pubkey: string, group: string, state: ClientState): void {
  try {
    const epoch = state.groupContext.epoch.toString();
    const secret = bytesToHex(state.keySchedule.exporterSecret);
    const history = readJson<Record<string, string>>(exporterHistoryKey(pubkey, group), {});
    if (history[epoch] === secret) return;
    history[epoch] = secret;
    const epochs = Object.keys(history).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).slice(-32);
    const trimmed: Record<string, string> = {};
    for (const key of epochs) trimmed[key] = history[key]!;
    writeJson(exporterHistoryKey(pubkey, group), trimmed);
  } catch {
    /* history is best-effort */
  }
}

function historicalExporterSecrets(pubkey: string, group: string, state: ClientState): Uint8Array[] {
  const current = bytesToHex(state.keySchedule.exporterSecret);
  const history = readJson<Record<string, string>>(exporterHistoryKey(pubkey, group), {});
  const secrets: Uint8Array[] = [];
  for (const hex of Object.values(history)) {
    if (hex === current) continue;
    try {
      secrets.push(hexToBytes(hex));
    } catch {
      /* skip malformed cache entry */
    }
  }
  return secrets;
}

// ── MLS key packages ──────────────────────────────────────────────

function wrapKeyPackage(keyPackage: KeyPackage): MlsMessage {
  return {
    version: protocolVersions.mls10,
    wireformat: wireformats.mls_key_package,
    keyPackage,
  };
}

export async function generateMlsKeyPackage(pubkey: string): Promise<KeyPackageBundle> {
  const { impl } = await ensureMlsCrypto();
  const privateKey = random32();
  const publicKey = ed25519.getPublicKey(privateKey);
  let proofExtension: Awaited<ReturnType<typeof buildAccountIdentityProofExtensionWithSigner>> | null = null;
  const leafNodeExtensions: import('ts-mls').LeafNodeExtension[] = [];
  const signer = getOptionalSigner();
  const signatureScheme = mlsSignatureScheme(CIPHERSUITE_NUMBER);
  if (signer) {
    const signerPubkey = await signer.getPublicKey().catch(() => '');
    if (signerPubkey.toLowerCase() === pubkey.toLowerCase()) {
      if (signer.signSchnorrDigest) {
        proofExtension = await buildAccountIdentityProofExtensionWithSigner({
          accountIdentity: hexToBytes(pubkey),
          mlsSignaturePublicKey: publicKey,
          ciphersuite: CIPHERSUITE_NUMBER,
          signDigest: (digest) => signer.signSchnorrDigest!(digest),
        });
        leafNodeExtensions.push(proofExtension);
      }
      const proofSigner = {
        getPublicKey: async () => signerPubkey,
        signEvent: (event: UnsignedEvent & { id?: string }) => signer.signEvent(event),
      };
      const v2Proof = await buildAccountIdentityProofV2({
        signer: proofSigner,
        ciphersuite: CIPHERSUITE_NUMBER,
        signatureScheme,
        mlsSignatureKey: publicKey,
      });
      let v3Proof: Uint8Array | undefined;
      try {
        v3Proof = await buildAccountIdentityProofV3({
          signer: proofSigner,
          ciphersuite: CIPHERSUITE_NUMBER,
          signatureScheme,
          mlsSignatureKey: publicKey,
        });
      } catch {
        // v3 is optional for a v2 group; omit it if PQ signing is unavailable.
        v3Proof = undefined;
      }
      leafNodeExtensions.push(makeAccountProofLeafDictionary({ v2Proof, v3Proof }));
    }
  }
  const wrap = await generateWelcomeWrapKeypair();
  const capabilities = defaultCapabilities();
  capabilities.extensions = [
    ...capabilities.extensions,
    APP_DATA_DICTIONARY_EXT,
    MARMOT_GROUP_DATA_EXT,
    LAST_RESORT_EXT,
    ...(proofExtension ? [ACCOUNT_IDENTITY_PROOF_EXT] : []),
  ];
  capabilities.proposals = [
    ...capabilities.proposals,
    defaultProposalTypes.update,
    appDataUpdateProposalType,
    selfRemoveProposalType,
  ];
  const bundle = await generateKeyPackageWithKey({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: hexToBytes(pubkey),
    },
    capabilities,
    lifetime: defaultLifetime(),
    extensions: [
      makeCustomExtension({
        extensionType: LAST_RESORT_EXT,
        extensionData: new Uint8Array(0),
      }),
      makeLeafIdentityDictionary([
        { componentId: COMP_LAST_RESORT, data: new Uint8Array(0) },
        { componentId: COMP_WELCOME_WRAP_KEY, data: encodeWelcomeWrapKeyComponent(wrap.publicKey) },
      ]),
    ],
    leafNodeExtensions: leafNodeExtensions.length > 0 ? leafNodeExtensions : [],
    signatureKeyPair: { signKey: privateKey, publicKey },
    cipherSuite: impl,
  });
  return { ...bundle, wrapSk: wrap.secretKey, wrapPk: wrap.publicKey };
}

function encodeStoredKeyPackage(bundle: KeyPackageBundle): {
  publicB64: string;
  privateB64: string;
  wrapSkB64?: string;
  wrapPkB64?: string;
} {
  return {
    publicB64: bytesToB64(encode(mlsMessageEncoder, wrapKeyPackage(bundle.publicPackage))),
    privateB64: bytesToB64(encode(privateKeyPackageEncoder, bundle.privatePackage)),
    ...(bundle.wrapSk && bundle.wrapPk
      ? { wrapSkB64: bytesToB64(bundle.wrapSk), wrapPkB64: bytesToB64(bundle.wrapPk) }
      : {}),
  };
}

function decodeStoredKeyPackage(stored: unknown): KeyPackageBundle | null {
  if (!stored || typeof stored !== 'object') return null;
  const value = stored as {
    publicB64?: unknown;
    privateB64?: unknown;
    wrapSkB64?: unknown;
    wrapPkB64?: unknown;
  };
  if (typeof value.publicB64 !== 'string' || typeof value.privateB64 !== 'string') return null;
  try {
    const msg = decode(mlsMessageDecoder, b64ToBytes(value.publicB64));
    const privatePackage = decode(privateKeyPackageDecoder, b64ToBytes(value.privateB64));
    if (!msg || msg.wireformat !== wireformats.mls_key_package || !privatePackage) return null;
    let wrapSk: Uint8Array | undefined;
    let wrapPk: Uint8Array | undefined;
    if (typeof value.wrapSkB64 === 'string' && typeof value.wrapPkB64 === 'string') {
      const sk = b64ToBytes(value.wrapSkB64);
      const pk = b64ToBytes(value.wrapPkB64);
      if (sk.length === 32 && pk.length === WELCOME_WRAP_KEY_LEN) {
        wrapSk = sk;
        wrapPk = pk;
      }
    }
    return { publicPackage: msg.keyPackage, privatePackage, ...(wrapSk ? { wrapSk } : {}), ...(wrapPk ? { wrapPk } : {}) };
  } catch {
    return null;
  }
}

function saveKeyPackage(pubkey: string, bundle: KeyPackageBundle): void {
  keyPackageCache.set(pubkey, bundle);
  writeJson(keyPackageKey(pubkey), encodeStoredKeyPackage(bundle));
}

function loadArchivedKeyPackages(pubkey: string): KeyPackageBundle[] {
  const raw = readJson<unknown[]>(keyPackageArchiveKey(pubkey), []);
  if (!Array.isArray(raw)) return [];
  const bundles: KeyPackageBundle[] = [];
  for (const item of raw.slice(-MAX_ARCHIVED_KEY_PACKAGES)) {
    const bundle = decodeStoredKeyPackage(item);
    if (bundle) bundles.push(bundle);
  }
  return bundles;
}

function archiveKeyPackage(pubkey: string, bundle: KeyPackageBundle): void {
  const raw = readJson<unknown[]>(keyPackageArchiveKey(pubkey), []);
  const entries = Array.isArray(raw) ? raw.slice(-MAX_ARCHIVED_KEY_PACKAGES) : [];
  const entry = encodeStoredKeyPackage(bundle);
  const deduped = entries.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    return (item as { publicB64?: unknown }).publicB64 !== entry.publicB64;
  });
  deduped.push(entry);
  writeJson(keyPackageArchiveKey(pubkey), deduped.slice(-MAX_ARCHIVED_KEY_PACKAGES));
}

function loadKeyPackage(pubkey: string): KeyPackageBundle | null {
  const cached = keyPackageCache.get(pubkey);
  if (cached) return cached;
  const stored = readJson<{ publicB64?: string; privateB64?: string } | null>(keyPackageKey(pubkey), null);
  const bundle = decodeStoredKeyPackage(stored);
  if (!bundle) return null;
  keyPackageCache.set(pubkey, bundle);
  return bundle;
}

async function loadOrCreateKeyPackage(pubkey: string): Promise<KeyPackageBundle> {
  const existing = loadKeyPackage(pubkey);
  if (existing) {
    let needsRegeneration = !existing.publicPackage.leafNode.capabilities.proposals
      .includes(defaultProposalTypes.update);
    if (!needsRegeneration && !hasAccountIdentityProof(existing.publicPackage.leafNode)) {
      const signer = getOptionalSigner();
      if (signer?.signSchnorrDigest) {
        const signerPubkey = await signer.getPublicKey().catch(() => '');
        if (signerPubkey.toLowerCase() === pubkey.toLowerCase()) needsRegeneration = true;
      }
    }
    if (!needsRegeneration) {
      const leafDict = readLeafAppDataDictionary(existing.publicPackage.leafNode);
      const hasV2Proof = leafDict.some((entry) => entry.componentId === COMP_ACCOUNT_IDENTITY_PROOF_V2);
      if (!existing.wrapSk || !existing.wrapPk || !hasV2Proof || !keyPackageHasWelcomeWrapKey(existing.publicPackage)) {
        needsRegeneration = true;
      }
    }
    if (needsRegeneration) {
      archiveKeyPackage(pubkey, existing);
      const generated = await generateMlsKeyPackage(pubkey);
      saveKeyPackage(pubkey, generated);
      try {
        // The published key package is now stale; force a refresh so peers do
        // not keep fetching a package whose private key moved to the archive.
        localStorage.removeItem(keyPackagePublishedKey(pubkey));
      } catch {
        /* ignore */
      }
      return generated;
    }
    return existing;
  }
  const generated = await generateMlsKeyPackage(pubkey);
  saveKeyPackage(pubkey, generated);
  return generated;
}

function mip00Slot(pubkey: string, deviceIndex = 0): string {
  // Marmot v2 slots are random per device, independent of the account key.
  if (deviceIndex === 0) return primaryDeviceSlot(pubkey);
  return bytesToHex(
    sha256(new TextEncoder().encode(`bchnostr:ts-mls:secondary-slot:${pubkey}:${deviceIndex}`)),
  );
}

function keyPackageFromWrappedBytes(bytes: Uint8Array): KeyPackage | null {
  try {
    const msg = decode(mlsMessageDecoder, bytes);
    return msg?.wireformat === wireformats.mls_key_package ? msg.keyPackage : null;
  } catch {
    return null;
  }
}

const MAX_KEY_PACKAGE_CONTENT_CHARS = 128 * 1024;
export const MAX_EVENT_TAGS = 256;
export const MAX_EVENT_TAG_VALUE_CHARS = 2048;
export const MAX_EVENT_TAG_TOTAL_CHARS = 64 * 1024;

export function eventTagsWithinLimits(tags: unknown, maxTags = MAX_EVENT_TAGS): boolean {
  if (!Array.isArray(tags) || tags.length > maxTags) return false;
  let total = 0;
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length === 0 || tag.length > 32) return false;
    for (const value of tag) {
      if (typeof value !== 'string' || value.length > MAX_EVENT_TAG_VALUE_CHARS) return false;
      total += value.length;
      if (total > MAX_EVENT_TAG_TOTAL_CHARS) return false;
    }
  }
  return true;
}

function keyPackageFromPaytacaContent(content: string): KeyPackage | null {
  if (typeof content !== 'string' || content.length > MAX_KEY_PACKAGE_CONTENT_CHARS) return null;
  const trimmed = content.trim();
  if (/^[0-9a-f]+$/i.test(trimmed)) {
    try {
      return keyPackageFromWrappedBytes(hexToBytes(trimmed));
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      data?: { mlsMessage?: unknown; mlsKeyPackage?: unknown };
    };
    const b64 = typeof parsed?.data?.mlsMessage === 'string'
      ? parsed.data.mlsMessage
      : typeof parsed?.data?.mlsKeyPackage === 'string'
        ? parsed.data.mlsKeyPackage
        : null;
    if (!b64) return null;
    return keyPackageFromWrappedBytes(b64ToBytes(b64));
  } catch {
    return null;
  }
}

export function keyPackageFromEvent(event: { content: string; tags: string[][] }): KeyPackage | null {
  if (
    typeof event.content !== 'string'
    || event.content.length > MAX_KEY_PACKAGE_CONTENT_CHARS
    || !eventTagsWithinLimits(event.tags, 128)
  ) {
    return null;
  }
  const encoding = event.tags.find((t) => t[0] === 'encoding')?.[1];
  try {
    if (encoding === 'base64' || (!encoding && /^[A-Za-z0-9+/]+={0,2}$/.test(event.content.trim()) && event.content.trim().length % 4 === 0)) {
      try {
        const bytes = b64ToBytes(event.content);
        const bare = decode(keyPackageDecoder, bytes);
        if (bare) return bare;
        const msg = decode(mlsMessageDecoder, bytes);
        if (msg?.wireformat === wireformats.mls_key_package) return msg.keyPackage;
      } catch {
        if (encoding === 'base64') throw new Error('invalid base64 key package');
      }
      // A non-encoding tag does not preclude legacy hex/JSON envelopes.
    }
    const bytes = /^[0-9a-f]+$/i.test(event.content) ? hexToBytes(event.content) : null;
    if (bytes) {
      const msg = decode(mlsMessageDecoder, bytes);
      if (msg?.wireformat === wireformats.mls_key_package) return msg.keyPackage;
    }
    return keyPackageFromPaytacaContent(event.content);
  } catch {
    return null;
  }
}

function tagValues(tags: string[][], name: string): string[] {
  const tag = tags.find((t) => t[0] === name);
  return tag ? tag.slice(1).filter((v) => typeof v === 'string') : [];
}

/** OPTN writes kind 10051 relay tags as `relay`; Paytaca writes `relays`. */
export function keyPackageRelayUrls(tags: string[][]): string[] {
  const urls: string[] = [];
  for (const tag of tags) {
    if ((tag[0] === 'relay' || tag[0] === 'relays') && typeof tag[1] === 'string' && tag[1]) {
      urls.push(tag[1]);
    }
  }
  return [...new Set(urls)];
}

export const MLS_KEY_PACKAGE_QUERY_LIMIT = 100;
export const PAYTACA_KEY_PACKAGE_QUERY_LIMIT = 20;
export const PAYTACA_ENVELOPE_INBOX_LIMIT = 200;
export const PAYTACA_ENVELOPE_GROUP_LIMIT = 500;

export function keyPackageEventsFilter(pubkey: string) {
  return {
    kinds: [KIND_KEY_PACKAGE, KIND_KEY_PACKAGE_LEGACY],
    authors: [pubkey],
    limit: MLS_KEY_PACKAGE_QUERY_LIMIT,
  };
}

/** Marmot v2 30443-only slot filter. */
export function keyPackageEventsFilterV2(pubkey: string) {
  return {
    kinds: [KIND_KEY_PACKAGE],
    authors: [pubkey],
    limit: MLS_KEY_PACKAGE_QUERY_LIMIT,
  };
}

export function paytacaKeyPackageFilter(pubkey: string) {
  return {
    kinds: [KIND_PAYTACA_ENVELOPE],
    authors: [pubkey],
    '#d': [PAYTACA_MLS_KEY_PACKAGE_D, PAYTACA_MLS_KEY_PACKAGE_ALT_D],
    limit: PAYTACA_KEY_PACKAGE_QUERY_LIMIT,
  };
}

export function paytacaEnvelopeInboxFilter(pubkey: string) {
  return {
    kinds: [KIND_PAYTACA_ENVELOPE],
    '#p': [pubkey],
    limit: PAYTACA_ENVELOPE_INBOX_LIMIT,
  };
}

export function paytacaEnvelopeGroupFilter(mlsGroupIds: string[]) {
  return {
    kinds: [KIND_PAYTACA_ENVELOPE],
    '#h': mlsGroupIds,
    limit: PAYTACA_ENVELOPE_GROUP_LIMIT,
  };
}

export async function ensureMlsKeyPackagePublished(pubkey: string): Promise<boolean> {
  // Load or migrate first: a stored key package that lacks the update
  // proposal capability is archived and its published timestamp is cleared so
  // the check below republishes the replacement immediately.
  await loadOrCreateKeyPackage(pubkey);
  try {
    const published = Number(localStorage.getItem(keyPackagePublishedKey(pubkey)) || '0');
    if (published && Math.floor(Date.now() / 1000) < published + KEY_PACKAGE_LIFETIME) {
      return false;
    }
  } catch {
    /* publish */
  }
  await publishMlsKeyPackage(pubkey);
  return true;
}

export async function publishMlsKeyPackage(pubkey: string): Promise<void> {
  const relays = allowedRelays();
  const bundle = await loadOrCreateKeyPackage(pubkey);
  const { impl } = await ensureMlsCrypto();
  const ref = await makeKeyPackageRef(bundle.publicPackage, impl.hash);
  const now = Math.floor(Date.now() / 1000);
  const hasProof = hasAccountIdentityProof(bundle.publicPackage.leafNode);
  const extensions = ['0x0006', '0xf2ee', '0x000a', ...(hasProof ? ['0xf2f1'] : [])];
  const appComponents = [
    '0x0001', '0x8001', '0x8003', '0x8004', '0x8009', '0x800c',
    ...(bundle.publicPackage.leafNode.extensions.some((ext) => ext.extensionType === APP_DATA_DICTIONARY_EXT) ? ['0x8011'] : []),
    ...(bundle.wrapPk ? ['0x8014'] : []),
  ];
  const mip00 = await signTemplate({
    kind: KIND_KEY_PACKAGE,
    created_at: now,
    content: bytesToB64(encode(keyPackageEncoder, bundle.publicPackage)),
    tags: [
      ['d', mip00Slot(pubkey)],
      ['mls_protocol_version', '1.0'],
      ['mls_ciphersuite', CIPHERSUITE_ID],
      ['mls_extensions', ...extensions],
      ['mls_proposals', '0x0002', '0x0008', '0x000a'],
      ['app_components', ...appComponents],
      ['i', bytesToHex(ref)],
      ['relays', ...relays],
      ['client', 'BCHNostr'],
    ],
  });
  const legacy = await signTemplate({
    kind: KIND_KEY_PACKAGE_LEGACY,
    created_at: now,
    content: bytesToHex(encode(mlsMessageEncoder, wrapKeyPackage(bundle.publicPackage))),
    tags: [
      ['mls_protocol_version', '1.0'],
      ['ciphersuite', CIPHERSUITE_ID],
      ['mls_extensions', ...extensions],
      ['relays', ...relays],
      ['-', ''],
    ],
  });
  const relayList = await signTemplate({
    kind: KIND_KEY_PACKAGE_RELAYS,
    created_at: now,
    content: '',
    tags: relays.map((url) => ['relay', url]),
  });
  const wrappedKeyPackageB64 = bytesToB64(encodeMlsBytes(wrapKeyPackage(bundle.publicPackage)));
  // OPTN reads d = paytaca:mls-key-package with data.mlsMessage; Paytaca's own
  // builder writes d = paytaca:mls-kp with data.mlsKeyPackage and a p tag.
  const paytacaKpOptn = await signTemplate({
    kind: KIND_PAYTACA_ENVELOPE,
    created_at: now,
    tags: [['d', PAYTACA_MLS_KEY_PACKAGE_D], ['p', pubkey]],
    content: JSON.stringify({
      name: 'Paytaca MLS',
      data: { mlsMessage: wrappedKeyPackageB64 },
    }),
  });
  const paytacaKpPaytaca = await signTemplate({
    kind: KIND_PAYTACA_ENVELOPE,
    created_at: now,
    tags: [['d', PAYTACA_MLS_KEY_PACKAGE_ALT_D], ['p', pubkey]],
    content: JSON.stringify({
      name: 'Paytaca MLS KeyPackage',
      data: { mlsKeyPackage: wrappedKeyPackageB64 },
    }),
  });
  await publishEvents(relays, [mip00, legacy, relayList, paytacaKpOptn, paytacaKpPaytaca], 'keyPackage');
  try {
    localStorage.setItem(keyPackagePublishedKey(pubkey), String(now));
  } catch {
    /* ignore */
  }
}

function verifyPeerKeyPackageProof(kp: KeyPackage, expectedPubkey: string): void {
  const holder = credentialPubkeyHex(kp.leafNode.credential);
  if (holder && holder !== expectedPubkey.toLowerCase()) {
    throw new Error('KeyPackage credential does not match invitee npub');
  }
  try {
    assertKeyPackageProofPlacement(kp);
    verifyPeerLeafAccountIdentityProof(kp.leafNode, CIPHERSUITE_NUMBER);
    verifyLeafMarmotV2Proofs(kp.leafNode, CIPHERSUITE_NUMBER, mlsSignatureScheme(CIPHERSUITE_NUMBER));
    validateAndExtractWelcomeWrapKey(kp);
  } catch (e) {
    throw new Error(
      `Peer account identity proof is invalid: ${e instanceof Error ? e.message : String(e)}`,
      { cause: e },
    );
  }
}

async function fetchPeerKeyPackage(
  pubkey: string,
  extraRelays: string[] = [],
): Promise<{
  keyPackage: KeyPackage;
  source: MlsWire;
  eventId: string;
  relays: string[];
  wrapKey?: { kemId: number; publicKey: Uint8Array };
} | null> {
  const base = allowedRelays(extraRelays);
  if (base.length === 0) return null;
  const kpPool = getPool('keyPackage');
  const list = await kpPool
    .get(base, { kinds: [KIND_KEY_PACKAGE_RELAYS], authors: [pubkey] }, queryAuthParams(5000))
    .catch(() => null);
  const memberRelays = list ? keyPackageRelayUrls(list.tags) : [];
  const lookup = allowedRelays([...extraRelays, ...memberRelays]);
  // Marmot v2 selection uses 30443 slots only; legacy kinds remain read-only
  // fallback when no 30443 candidate exists.
  const events = await kpPool
    .querySync(lookup, keyPackageEventsFilterV2(pubkey), queryAuthParams(6000))
    .catch(() => [] as Event[]);
  events.sort((a, b) => b.created_at - a.created_at);
  for (const event of events) {
    const kp = keyPackageFromEvent(event);
    if (!kp) continue;
    const holder = credentialPubkeyHex(kp.leafNode.credential);
    if (holder && holder !== pubkey.toLowerCase()) continue;
    try {
      verifyPeerKeyPackageProof(kp, pubkey);
    } catch {
      continue;
    }
    return {
      keyPackage: kp,
      source: 'nip-ee',
      eventId: event.id,
      relays: tagValues(event.tags, 'relays'),
      wrapKey: extractWelcomeWrapKey(kp) ?? undefined,
    };
  }
  const legacyEvents = await kpPool
    .querySync(lookup, keyPackageEventsFilter(pubkey), queryAuthParams(6000))
    .catch(() => [] as Event[]);
  legacyEvents.sort((a, b) => b.created_at - a.created_at);
  for (const event of legacyEvents) {
    const kp = keyPackageFromEvent(event);
    if (!kp) continue;
    const holder = credentialPubkeyHex(kp.leafNode.credential);
    if (holder && holder !== pubkey.toLowerCase()) continue;
    try {
      verifyPeerKeyPackageProof(kp, pubkey);
    } catch {
      continue;
    }
    return {
      keyPackage: kp, source: 'nip-ee', eventId: event.id,
      relays: tagValues(event.tags, 'relays'),
      wrapKey: extractWelcomeWrapKey(kp) ?? undefined,
    };
  }
  const paytaca = await kpPool
    .get(lookup, paytacaKeyPackageFilter(pubkey), queryAuthParams(5000))
    .catch(() => null);
  if (paytaca) {
    const kp = keyPackageFromEvent(paytaca);
    if (kp) {
      const holder = credentialPubkeyHex(kp.leafNode.credential);
      if (!holder || holder === pubkey.toLowerCase()) {
        verifyPeerKeyPackageProof(kp, pubkey);
        return {
          keyPackage: kp,
          source: 'paytaca',
          eventId: paytaca.id,
          relays: tagValues(paytaca.tags, 'relays'),
        };
      }
    }
  }
  return null;
}

// ── MLS wire helpers ──────────────────────────────────────────────

export function encodeMlsBytes(msg: MlsMessage): Uint8Array {
  return encode(mlsMessageEncoder, msg);
}

export function decodeMlsBytes(bytes: Uint8Array): MlsMessage | null {
  return decode(mlsMessageDecoder, bytes) ?? null;
}

async function nostrExporterKeyFromSecret(exporterSecret: Uint8Array): Promise<Uint8Array> {
  const { impl } = await ensureMlsCrypto();
  return mlsExporter(
    exporterSecret,
    'nostr',
    new Uint8Array(0),
    32,
    impl,
  );
}

async function marmotGroupEventKeyFromSecret(exporterSecret: Uint8Array): Promise<Uint8Array> {
  const { impl } = await ensureMlsCrypto();
  return mlsExporter(
    exporterSecret,
    'marmot',
    new TextEncoder().encode('group-event'),
    32,
    impl,
  );
}

export async function nostrExporterKey(state: ClientState): Promise<Uint8Array> {
  return nostrExporterKeyFromSecret(state.keySchedule.exporterSecret);
}

export async function marmotGroupEventKey(state: ClientState): Promise<Uint8Array> {
  return marmotGroupEventKeyFromSecret(state.keySchedule.exporterSecret);
}

function nip44DecryptWithExporter(exporter: Uint8Array, payload: string): string {
  const pub = getPublicKey(exporter);
  return nip44Decrypt(payload, getConversationKey(exporter, pub));
}

function nip44EncryptWithExporter(exporter: Uint8Array, plaintext: string): string {
  const pub = getPublicKey(exporter);
  return nip44Encrypt(plaintext, getConversationKey(exporter, pub));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export async function encryptKind445Content(
  state: ClientState,
  mlsMsg: MlsMessage,
): Promise<string> {
  const key = await marmotGroupEventKey(state);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  try {
    return bytesToB64(concatBytes(nonce, chacha20poly1305(key, nonce).encrypt(encodeMlsBytes(mlsMsg))));
  } finally {
    key.fill(0);
  }
}

export async function decryptKind445Content(
  state: ClientState,
  content: string,
  historicalExporterSecrets: Uint8Array[] = [],
): Promise<MlsMessage | null> {
  let packed: Uint8Array | null;
  try {
    packed = b64ToBytes(content);
  } catch {
    packed = null;
  }
  const exporterSecrets = [
    state.keySchedule.exporterSecret,
    ...historicalExporterSecrets,
  ];
  if (packed && packed.length > 12) {
    for (const secret of exporterSecrets) {
      try {
        const key = await marmotGroupEventKeyFromSecret(secret);
        try {
          const plain = chacha20poly1305(key, packed.subarray(0, 12)).decrypt(packed.subarray(12));
          const msg = decodeMlsBytes(plain);
          if (msg) return msg;
        } finally {
          key.fill(0);
        }
      } catch {
        /* try the next epoch or the NIP-44 fallback */
      }
    }
  }
  for (const secret of exporterSecrets) {
    const exporter = await nostrExporterKeyFromSecret(secret);
    try {
      const hex = nip44DecryptWithExporter(exporter, content);
      const msg = decodeMlsBytes(hexToBytes(hex));
      if (msg) return msg;
    } catch {
      /* try the next key */
    } finally {
      exporter.fill(0);
    }
  }
  return null;
}

export async function buildKind445(
  state: ClientState,
  mlsMsg: MlsMessage,
  nostrGroupIdHex: string,
): Promise<Event> {
  const content = await encryptKind445Content(state, mlsMsg);
  const ephemeral = generateSecretKey();
  try {
    return finalizeEvent(
      {
        kind: KIND_GROUP_EVENT,
        created_at: Math.floor(Date.now() / 1000),
        content,
        tags: [['h', nostrGroupIdHex]],
      },
      ephemeral,
    );
  } finally {
    ephemeral.fill(0);
  }
}

/** Paytaca NIP-EE kind 445 encryption: NIP-44 v2 with the nostr exporter secret. */
export async function buildKind445Nip44Exporter(
  state: ClientState,
  mlsMsg: MlsMessage,
  nostrGroupIdHex: string,
): Promise<Event> {
  const exporter = await nostrExporterKey(state);
  try {
    const content = nip44EncryptWithExporter(exporter, bytesToHex(encodeMlsBytes(mlsMsg)));
    const ephemeral = generateSecretKey();
    try {
      return finalizeEvent(
        {
          kind: KIND_GROUP_EVENT,
          created_at: Math.floor(Date.now() / 1000),
          content,
          tags: [['h', nostrGroupIdHex]],
        },
        ephemeral,
      );
    } finally {
      ephemeral.fill(0);
    }
  } finally {
    exporter.fill(0);
  }
}

/** Paytaca legacy kind 30078 MLS envelope (inner kinds 30117 / 30118 / 30119). */
export function buildPaytacaMlsEvent(
  mlsMsg: MlsMessage,
  mlsKind: number,
  mlsGroupIdHex: string,
  roomId: string,
  memberPubkeys: string[] = [],
): { kind: number; created_at: number; tags: string[][]; content: string } {
  const bytes = encodeMlsBytes(mlsMsg);
  const recipients = [...new Set(
    memberPubkeys
      .filter((pk): pk is string => typeof pk === 'string' && pk.length > 0)
      .map((pk) => pk.toLowerCase()),
  )];
  return {
    kind: KIND_PAYTACA_ENVELOPE,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['d', `${PAYTACA_MLS_MSG_D_PREFIX}:${mlsKind}:${mlsGroupIdHex}:${crypto.randomUUID()}`],
      ['h', mlsGroupIdHex],
      ['r', roomId],
      ['k', String(mlsKind)],
      ...recipients.map((pk) => ['p', pk]),
    ],
    content: JSON.stringify({
      name: 'Paytaca MLS',
      data: { mlsKind, mlsMessage: bytesToB64(bytes) },
    }),
  };
}

const MAX_PAYTACA_ENVELOPE_CHARS = 256 * 1024;

export function decodeMlsEventContent(content: string): {
  kind: number | null;
  bytes: Uint8Array | null;
} {
  if (typeof content !== 'string' || content.length > MAX_PAYTACA_ENVELOPE_CHARS) {
    return { kind: null, bytes: null };
  }
  try {
    const parsed = JSON.parse(content) as {
      data?: { mlsMessage?: unknown; mlsKind?: unknown };
    };
    if (parsed?.data && typeof parsed.data.mlsMessage === 'string') {
      return {
        kind: typeof parsed.data.mlsKind === 'number' ? parsed.data.mlsKind : null,
        bytes: b64ToBytes(parsed.data.mlsMessage),
      };
    }
  } catch {
    /* not a Paytaca envelope */
  }
  return { kind: null, bytes: null };
}

export function mlsContentBytes(event: { content: string; tags: string[][] }): Uint8Array {
  const encoding = event.tags.find((t) => t[0] === 'encoding')?.[1];
  if (encoding === 'base64') return b64ToBytes(event.content);
  return hexToBytes(event.content);
}

export function innerKind9(pubkey: string, text: string, createdAt = Math.floor(Date.now() / 1000)) {
  const base: UnsignedEvent = {
    kind: KIND_CHAT,
    pubkey,
    created_at: createdAt,
    content: text,
    tags: [],
  };
  return { ...base, id: getEventHash(base) };
}

export function parseApplicationPayload(bytes: Uint8Array): {
  text: string;
  from?: string;
  at?: number;
  kind?: number;
} {
  const raw = new TextDecoder().decode(bytes);
  try {
    const parsed = JSON.parse(raw) as {
      kind?: number;
      content?: string;
      pubkey?: string;
      created_at?: number;
    };
    if (
      (parsed.kind === 9 || parsed.kind === 14 || parsed.kind === 15) &&
      typeof parsed.content === 'string'
    ) {
      return {
        text: parsed.content,
        from: parsed.pubkey,
        at: parsed.created_at,
        kind: parsed.kind,
      };
    }
  } catch {
    /* raw UTF-8 from other clients */
  }
  return { text: raw };
}

/**
 * Paytaca treats MLS application plaintext as the displayed message text, so
 * groups with Paytaca-style members or wire get raw text. OPTN's parser falls
 * back to raw UTF-8, so mixed groups keep working; native groups keep the
 * JSON kind 9 payload with sender pubkey, timestamp and NIP-01 id.
 */
export function groupMessagePayload(
  record: Pick<MlsGroupRecord, 'preferNip44Exporter' | 'paytacaDual' | 'wire'>,
  state: ClientState | null,
  pubkey: string,
  text: string,
  createdAt: number,
): string {
  const paytaca = Boolean(
    record.preferNip44Exporter
    || record.paytacaDual
    || record.wire === 'paytaca'
    || (state && hasPaytacaStyleMember(state)),
  );
  return paytaca ? text : JSON.stringify(innerKind9(pubkey, text, createdAt));
}

// ── Group state helpers ───────────────────────────────────────────

function leafIsPaytacaStyle(leaf: { credential?: unknown }): boolean {
  const credential = leaf.credential as { credentialType?: number; identity?: Uint8Array } | undefined;
  if (!credential || credential.credentialType !== defaultCredentialTypes.basic) return false;
  const identity = credential.identity;
  if (!identity || identity.length !== 64) return false;
  return /^[0-9a-f]{64}$/i.test(new TextDecoder().decode(identity));
}

function hasPaytacaStyleMember(state: ClientState): boolean {
  return getGroupMembers(state).some((leaf) => leafIsPaytacaStyle(leaf));
}

function keyPackageIsPaytacaStyle(kp: KeyPackage): boolean {
  return leafIsPaytacaStyle(kp.leafNode);
}

function coalescedMemberPubKeys(state: ClientState): string[] {
  const pubkeys = new Set<string>();
  for (const leaf of getGroupMembers(state)) {
    const pk = credentialPubkeyHex(leaf.credential);
    if (pk) pubkeys.add(pk);
  }
  return [...pubkeys];
}

export function authenticatedSender(
  state: ClientState,
  senderLeafIndex: number | undefined,
  claimedFrom?: string,
  ratchetTree: ClientState['ratchetTree'] = state.ratchetTree,
): string | null {
  if (typeof senderLeafIndex !== 'number') return null;
  const node = ratchetTree[senderLeafIndex * 2];
  if (!node || node.nodeType !== nodeTypes.leaf) return null;
  const pubkey = credentialPubkeyHex(node.leaf.credential);
  if (!pubkey) return null;
  if (claimedFrom && claimedFrom.toLowerCase() !== pubkey) return null;
  return pubkey;
}

interface ProposalLike {
  proposalType?: number;
  add?: { keyPackage: KeyPackage };
  update?: { leafNode?: { credential?: unknown } };
  appDataUpdate?: {
    componentId?: number;
    operation?: string;
    update?: Uint8Array;
  };
}

function isAdminOnlyProposal(proposal: ProposalLike): boolean {
  return proposal.proposalType === defaultProposalTypes.add
    || proposal.proposalType === defaultProposalTypes.remove
    || proposal.proposalType === defaultProposalTypes.group_context_extensions
    || proposal.proposalType === appDataUpdateProposalType;
}

function validateAppDataUpdateProposal(proposal: ProposalLike): boolean {
  const update = proposal.appDataUpdate;
  if (!update || typeof update.componentId !== 'number') return false;
  if (update.operation !== 'update' || !(update.update instanceof Uint8Array)) {
    // Removing core group metadata is never exposed by this client.
    return false;
  }
  if (update.update.length > 8192) return false;
  try {
    switch (update.componentId) {
      case COMP_PROFILE:
        return decodeGroupProfileComponent(update.update) !== null;
      case COMP_ADMIN_POLICY: {
        const admins = decodeAdminPolicyComponent(update.update);
        return admins !== null && admins.length > 0;
      }
      case COMP_NOSTR_ROUTING:
        decodeNostrRoutingComponent(update.update);
        return true;
      case COMP_BCHNOSTR_VISIBILITY:
        return update.update.length === 1 && (update.update[0] === 0 || update.update[0] === 1);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

function updateKeepsIdentity(
  state: ClientState,
  senderLeafIndex: number | undefined,
  proposal: ProposalLike,
): boolean {
  if (proposal.proposalType !== defaultProposalTypes.update) return true;
  if (senderLeafIndex === undefined) return false;
  const oldPubkey = authenticatedSender(state, senderLeafIndex);
  const newPubkey = credentialPubkeyHex(proposal.update?.leafNode?.credential);
  return !!oldPubkey && !!newPubkey && oldPubkey === newPubkey;
}

function proposalPubkey(proposal: ProposalLike): string | null | undefined {
  if (proposal.proposalType !== defaultProposalTypes.add || !proposal.add) return undefined;
  return credentialPubkeyHex(proposal.add.keyPackage.leafNode.credential);
}

export function createMlsIncomingPolicy(
  state: ClientState,
  adminPubKeys: string[],
  onAdd?: (keyPackage: KeyPackage) => void,
): IncomingMessageCallback {
  const existing = new Set(coalescedMemberPubKeys(state));
  const admins = new Set(adminPubKeys.map((pk) => pk.toLowerCase()));
  const senderPubkey = (leafIndex: number | undefined) => (
    leafIndex === undefined ? null : authenticatedSender(state, leafIndex)
  );
  return (incoming) => {
    if (incoming.kind === 'proposal') {
      const proposal = incoming.proposal.proposal as unknown as ProposalLike;
      const pubkey = proposalPubkey(proposal);
      if (typeof pubkey === 'string' && existing.has(pubkey)) return 'reject';
      if (pubkey === null) return 'reject';
      if (!updateKeepsIdentity(state, incoming.proposal.senderLeafIndex, proposal)) return 'reject';
      if (isAdminOnlyProposal(proposal)) {
        const proposalSender = senderPubkey(incoming.proposal.senderLeafIndex);
        if (proposalSender === null || !admins.has(proposalSender.toLowerCase())) return 'reject';
      }
      if (proposal.proposalType === appDataUpdateProposalType && !validateAppDataUpdateProposal(proposal)) {
        return 'reject';
      }
      return 'accept';
    }
    const sender = senderPubkey(incoming.senderLeafIndex);
    const senderIsAdmin = sender !== null && admins.has(sender.toLowerCase());
    for (const entry of incoming.proposals) {
      const entryProposal = entry.proposal as unknown as ProposalLike;
      if (!updateKeepsIdentity(state, entry.senderLeafIndex, entryProposal)) {
        return 'reject';
      }
      if (isAdminOnlyProposal(entryProposal)) {
        const entrySender = senderPubkey(entry.senderLeafIndex);
        if (entrySender === null || !admins.has(entrySender.toLowerCase())) return 'reject';
      }
      if (entryProposal.proposalType === appDataUpdateProposalType && !validateAppDataUpdateProposal(entryProposal)) {
        return 'reject';
      }
    }
    const proposals = incoming.proposals.map((p) => p.proposal as unknown as ProposalLike);
    const membership = proposals.some(isAdminOnlyProposal);
    if (membership && !senderIsAdmin) return 'reject';
    const seen = new Set(existing);
    for (const proposal of proposals) {
      if (proposal.proposalType !== defaultProposalTypes.add) continue;
      const pubkey = proposalPubkey(proposal);
      if (!pubkey || seen.has(pubkey)) return 'reject';
      seen.add(pubkey);
      if (proposal.add) onAdd?.(proposal.add.keyPackage);
    }
    return 'accept';
  };
}

export function keyPackageEventSignedBy(
  event: { pubkey: string; content: string; tags: string[][] },
  pubkey: string,
  signaturePublicKey: Uint8Array,
): boolean {
  const normalized = pubkey.toLowerCase();
  if (event.pubkey !== normalized) return false;
  const kp = keyPackageFromEvent(event);
  if (!kp) return false;
  if (credentialPubkeyHex(kp.leafNode.credential) !== normalized) return false;
  return sameSigKey(kp.leafNode.signaturePublicKey, signaturePublicKey);
}

async function keyPackageSignedBy(pubkey: string, signaturePublicKey: Uint8Array): Promise<boolean> {
  const normalized = pubkey.toLowerCase();
  const base = allowedRelays();
  if (base.length === 0) return false;
  const kpPool = getPool('keyPackage');
  const list = await kpPool
    .get(base, { kinds: [KIND_KEY_PACKAGE_RELAYS], authors: [normalized] }, queryAuthParams(4000))
    .catch(() => null);
  const memberRelays = list ? keyPackageRelayUrls(list.tags) : [];
  const lookup = allowedRelays([...memberRelays]);
  // Verify against every accepted KeyPackage source, including legacy kind
  // 443 events, otherwise members reject commits that added a 443 invitee.
  const events = await kpPool
    .querySync(lookup, keyPackageEventsFilter(normalized), queryAuthParams(6000))
    .catch(() => [] as Event[]);
  const legacyEvents = await kpPool
    .querySync(lookup, paytacaKeyPackageFilter(normalized), queryAuthParams(6000))
    .catch(() => [] as Event[]);
  for (const event of [...events, ...legacyEvents]) {
    if (keyPackageEventSignedBy(event, normalized, signaturePublicKey)) return true;
  }
  return false;
}

export function leafIdentityContinuity(
  oldState: ClientState,
  newState: ClientState,
  addedKeyPackages: KeyPackage[],
): boolean {
  const expectedCredentials = new Map<string, string>();
  for (const kp of addedKeyPackages) {
    const sigKey = bytesToHex(kp.leafNode.signaturePublicKey);
    const pubkey = credentialPubkeyHex(kp.leafNode.credential);
    if (!pubkey || expectedCredentials.has(sigKey)) return false;
    expectedCredentials.set(sigKey, pubkey);
  }
  const seenSigKeys = new Set<string>();
  const total = Math.max(oldState.ratchetTree.length, newState.ratchetTree.length);
  for (let nodeIndex = 0; nodeIndex < total; nodeIndex += 2) {
    const oldNode = oldState.ratchetTree[nodeIndex];
    const newNode = newState.ratchetTree[nodeIndex];
    if (!newNode || newNode.nodeType !== nodeTypes.leaf) continue;
    const newSigKey = bytesToHex(newNode.leaf.signaturePublicKey);
    if (seenSigKeys.has(newSigKey)) return false;
    seenSigKeys.add(newSigKey);
    const newPubkey = credentialPubkeyHex(newNode.leaf.credential);
    if (!newPubkey) return false;
    const expected = expectedCredentials.get(newSigKey);
    if (expected !== undefined) {
      if (newPubkey !== expected) return false;
      continue;
    }
    if (!oldNode || oldNode.nodeType !== nodeTypes.leaf) return false;
    const oldPubkey = credentialPubkeyHex(oldNode.leaf.credential);
    if (!oldPubkey || oldPubkey !== newPubkey) return false;
  }
  return true;
}

async function verifyAddedKeyPackages(
  oldState: ClientState,
  newState: ClientState,
  addedKeyPackages: KeyPackage[],
): Promise<boolean> {
  if (!leafIdentityContinuity(oldState, newState, addedKeyPackages)) return false;
  const oldPubkeys = new Set(
    getGroupMembers(oldState)
      .map((leaf) => credentialPubkeyHex(leaf.credential))
      .filter((pk): pk is string => typeof pk === 'string'),
  );
  const leaves = getGroupMembers(newState);
  const newLeaves = new Map<string, typeof leaves[number][]>();
  for (const leaf of leaves) {
    const sigKey = bytesToHex(leaf.signaturePublicKey);
    const list = newLeaves.get(sigKey) ?? [];
    list.push(leaf);
    newLeaves.set(sigKey, list);
  }
  for (const kp of addedKeyPackages) {
    const pubkey = credentialPubkeyHex(kp.leafNode.credential);
    if (!pubkey || oldPubkeys.has(pubkey)) return false;
    const sigKey = bytesToHex(kp.leafNode.signaturePublicKey);
    const matching = newLeaves.get(sigKey) ?? [];
    if (matching.length !== 1) return false;
    const leaf = matching[0]!;
    if (credentialPubkeyHex(leaf.credential) !== pubkey) return false;
    try {
      assertKeyPackageProofPlacement(kp);
      verifyLeafMarmotV2Proofs(kp.leafNode, CIPHERSUITE_NUMBER, mlsSignatureScheme(CIPHERSUITE_NUMBER));
      validateAndExtractWelcomeWrapKey(kp);
    } catch {
      return false;
    }
    if (!(await keyPackageSignedBy(pubkey, leaf.signaturePublicKey))) return false;
  }
  for (const leaf of leaves) {
    try {
      verifyPeerLeafAccountIdentityProof(leaf, CIPHERSUITE_NUMBER);
    } catch {
      return false;
    }
  }
  return true;
}

function messageEpoch(msg: MlsMessage): bigint | null {
  if (msg.wireformat === wireformats.mls_private_message) return msg.privateMessage.epoch;
  if (msg.wireformat === wireformats.mls_public_message) return msg.publicMessage.content.epoch;
  return null;
}

async function paceAfterCommit(record: MlsGroupRecord | null): Promise<void> {
  const last = record?.lastCommitAt ?? 0;
  if (!last) return;
  const waitMs = Math.min(3000, (last + 1) * 1000 - Date.now());
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
}

function extractGroupData(state: ClientState) {
  const extensions = state.groupContext.extensions as unknown as {
    extensionType?: number;
    extensionData?: Uint8Array;
  }[];
  const ext = extensions.find((e) => e.extensionType === MARMOT_GROUP_DATA_EXT);
  const legacy = ext?.extensionData ? decodeNostrGroupData(ext.extensionData) : null;
  const routing = extractRoutingFromGroupExtensions(state.groupContext.extensions);
  const v2Dict = readGroupAppDataDictionary(state.groupContext.extensions);
  const profileEntry = v2Dict.find((entry) => entry.componentId === COMP_PROFILE);
  const adminEntry = v2Dict.find((entry) => entry.componentId === COMP_ADMIN_POLICY);
  const v2Profile = profileEntry ? decodeGroupProfileComponent(profileEntry.data) : null;
  const v2Admins = adminEntry ? decodeAdminPolicyComponent(adminEntry.data) : null;
  const visibility = extractVisibilityFromGroupExtensions(state.groupContext.extensions) ?? undefined;
  const base = legacy ?? (routing ? {
    nostrGroupId: routing.nostrGroupId,
    name: 'MLS Group',
    description: '',
    adminPubKeys: [] as string[],
    relays: [] as string[],
  } : null);
  if (!base) return null;
  return {
    ...base,
    nostrGroupId: routing?.nostrGroupId ?? base.nostrGroupId,
    name: v2Profile?.name || base.name,
    description: v2Profile?.description || base.description,
    adminPubKeys: v2Admins ?? base.adminPubKeys,
    relays: routing?.relays ?? base.relays,
    ...(visibility ? { visibility } : {}),
  };
}

function groupRelays(record: MlsGroupRecord | null, extra: string[] = []): string[] {
  return allowedRelays([...(record?.relays ?? []), ...extra]);
}

function updateRecordFromState(pubkey: string, nostrGroupIdHex: string, state: ClientState): MlsGroupRecord | null {
  const record = findGroup(pubkey, nostrGroupIdHex);
  if (!record) return null;
  const data = extractGroupData(state);
  if (data) {
    record.name = data.name || record.name;
    record.description = data.description;
    if (data.adminPubKeys.length > 0) record.adminPubKeys = data.adminPubKeys;
    record.relays = allowedRelays(data.relays);
    if (data.visibility) record.visibility = data.visibility;
  }
  record.memberPubKeys = coalescedMemberPubKeys(state);
  if (hasPaytacaStyleMember(state)) record.preferNip44Exporter = true;
  rememberGroup(pubkey, record);
  return record;
}

export async function createMlsGroup(
  pubkey: string,
  name: string,
  description = '',
  relays: string[] = [],
  opts?: { visibility?: MlsVisibility; marmotV2?: boolean },
): Promise<MlsGroupRecord> {
  const { impl } = await ensureMlsCrypto();
  const bundle = await loadOrCreateKeyPackage(pubkey);
  const targets = allowedRelays(relays);
  const groupId = random32();
  const nostrGroupId = random32();
  const groupData = encodeNostrGroupData({
    nostrGroupId,
    name: name || 'MLS Group',
    description,
    adminPubKeys: [pubkey],
    relays: targets,
  });
  const state = await createGroup({
    context: mlsContext(impl),
    groupId,
    keyPackage: bundle.publicPackage,
    privateKeyPackage: bundle.privatePackage,
    // Only the 0xF2EE group data extension: OPTN and Paytaca both advertise it,
    // while Paytaca key packages do not advertise 0x0006 (app data dictionary).
    // A group context extension that a key package does not list makes ts-mls
    // reject adding that member.
    extensions: [
      makeCustomExtension({
        extensionType: MARMOT_GROUP_DATA_EXT,
        extensionData: groupData,
      }),
      ...(opts?.marmotV2 ? [makeMarmotV2GroupAppDataExtension({
        name: name || 'MLS Group',
        description,
        adminPubKey: pubkey,
        nostrGroupId,
        relays: targets,
        visibility: opts.visibility ?? 'open',
      })] : []),
    ],
  });
  const record: MlsGroupRecord = {
    nostrGroupIdHex: bytesToHex(nostrGroupId),
    mlsGroupIdHex: bytesToHex(groupId),
    name: name || 'MLS Group',
    description,
    relays: targets,
    adminPubKeys: [pubkey],
    memberPubKeys: [pubkey],
    ownerPubKey: pubkey,
    visibility: opts?.visibility ?? 'open',
    roomId: crypto.randomUUID(),
    wire: 'nip-ee',
    paytacaDual: false,
    preferNip44Exporter: false,
    createdAt: Math.floor(Date.now() / 1000),
  };
  saveState(pubkey, record.nostrGroupIdHex, state);
  rememberGroup(pubkey, record);
  return record;
}

export async function commitAddMember(
  state: ClientState,
  inviteeKeyPackage: KeyPackage,
) {
  const { impl } = await ensureMlsCrypto();
  return createCommit({
    context: mlsContext(impl),
    state,
    extraProposals: [
      {
        proposalType: defaultProposalTypes.add,
        add: { keyPackage: inviteeKeyPackage },
      },
    ],
    ratchetTreeExtension: true,
  });
}

export async function encryptMlsMessage(state: ClientState, text: string) {
  const { impl } = await ensureMlsCrypto();
  return createApplicationMessage({
    context: mlsContext(impl),
    state,
    message: new TextEncoder().encode(text),
  });
}

async function publishCommit(
  pubkey: string,
  nostrGroupIdHex: string,
  previousState: ClientState,
  result: { commit: MlsMessage; newState: ClientState; welcome?: MlsMessage },
  welcome?: {
    recipient: string;
    keyPackageEventId: string;
    relays: string[];
    paytacaSource?: boolean;
    wrapKey?: Uint8Array;
    keyPackageRef?: Uint8Array;
  },
): Promise<void> {
  const record = findGroup(pubkey, nostrGroupIdHex);
  const relays = groupRelays(record);
  // A commit is encrypted with the epoch that made it (the receiver's current
  // state). Persist the advanced ratchet before publishing so a failed ack
  // can never reuse the same MLS generation.
  let commitEvents: Event[];
  if (record?.visibility === 'private') {
    const recipients = (welcome
      ? coalescedMemberPubKeys(previousState)
      : coalescedMemberPubKeys(result.newState)
    ).filter((pk) => pk.toLowerCase() !== pubkey.toLowerCase());
    commitEvents = recipients.length > 0
      ? await wrapPrivateRumor(unsignedMlsRumor(pubkey, nostrGroupIdHex, result.commit), recipients)
      : [];
  } else {
    const useExporter = Boolean(
      record?.preferNip44Exporter || record?.paytacaDual || record?.wire === 'paytaca',
    );
    commitEvents = [
      useExporter
        ? await buildKind445Nip44Exporter(previousState, result.commit, nostrGroupIdHex)
        : await buildKind445(previousState, result.commit, nostrGroupIdHex),
    ];
  }
  if (record && record.visibility !== 'private' && (record.paytacaDual || record.wire === 'paytaca')) {
    commitEvents.push(
      await signTemplate(
        buildPaytacaMlsEvent(
          result.commit,
          MLS_KIND_COMMIT,
          record.mlsGroupIdHex,
          record.roomId,
          coalescedMemberPubKeys(result.newState),
        ),
      ),
    );
  }
  const welcomeRelays = welcome ? allowedRelays(welcome.relays) : [];
  const welcomeEvents: Event[] = [];
  if (welcome && result.welcome) {
    const welcomeBytes = encodeMlsBytes(result.welcome);
    // Private groups without a visibility component (legacy-compatible groups
    // or pre-component groups) cannot carry visibility in a kind 442 welcome,
    // whose rumor tags must be empty. Use the tagged kind 444 welcome instead
    // so the invitee joins as private rather than accidentally open.
    const privateWithoutVisibilityComponent = record?.visibility === 'private'
      && extractVisibilityFromGroupExtensions(result.newState.groupContext.extensions) === null;
    if (welcome.wrapKey && welcome.keyPackageRef && !privateWithoutVisibilityComponent) {
      // Marmot v2 kind 442 post-quantum welcome under the KeyPackage 0x8014 wrap key.
      const pq = await encryptMarmotPqWelcomeV1({
        mlsWelcomeBytes: welcomeBytes,
        recipientPubkey: hexToBytes(welcome.recipient),
        wrapPubkey: welcome.wrapKey,
        keyPackageRef: welcome.keyPackageRef,
        deliveryKind: 1,
      });
      welcomeEvents.push(createPqWelcomeGiftWrap({
        recipientPubkey: welcome.recipient,
        welcomeV1: pq.welcomeV1,
      }));
    } else {
      const welcomeEvent = await giftWrap(
        welcome.recipient,
        bytesToHex(welcomeBytes),
        KIND_WELCOME,
        [
          ['relays', ...welcomeRelays],
          ['e', welcome.keyPackageEventId],
          ['visibility', record?.visibility ?? 'open'],
        ],
      );
      welcomeEvents.push(welcomeEvent);
    }
    if (welcome.paytacaSource && record && record.visibility !== 'private') {
      welcomeEvents.push(
        await signTemplate(
          buildPaytacaMlsEvent(
            result.welcome,
            MLS_KIND_WELCOME,
            record.mlsGroupIdHex,
            record.roomId,
            coalescedMemberPubKeys(result.newState),
          ),
        ),
      );
    }
  }
  saveState(pubkey, nostrGroupIdHex, result.newState);
  updateRecordFromState(pubkey, nostrGroupIdHex, result.newState);
  const updated = findGroup(pubkey, nostrGroupIdHex);
  if (updated) {
    const commitAt = Math.floor(Date.now() / 1000);
    updated.lastCommitAt = Math.max(updated.lastCommitAt ?? 0, commitAt);
    rememberGroup(pubkey, updated);
  }
  if (welcomeEvents.length > 0) await publishEvents([...welcomeRelays, ...relays], welcomeEvents, 'inbox');
  if (commitEvents.length > 0) await publishEvents(relays, commitEvents, 'group');
}

export async function addMlsMembers(
  pubkey: string,
  nostrGroupIdHex: string,
  invitees: string[],
): Promise<MlsGroupRecord> {
  const record = findGroup(pubkey, nostrGroupIdHex);
  if (!record) throw new Error('MLS group not found');
  if (!record.adminPubKeys.includes(pubkey.toLowerCase())) {
    throw new Error('Only a group admin can add members');
  }
  const normalizedInvitees = [...new Set(
    invitees.map((invitee) => invitee.toLowerCase()).filter(Boolean),
  )];
  if (record.visibility === 'private') {
    const existing = new Set(record.memberPubKeys.map((pk) => pk.toLowerCase()));
    const newInvitees = normalizedInvitees.filter((invitee) => !existing.has(invitee));
    assertPrivateGroupCapacity(record.memberPubKeys, newInvitees);
  }
  const state = loadState(pubkey, nostrGroupIdHex);
  if (!state) throw new Error('MLS group state not found');
  const packages: {
    keyPackage: KeyPackage;
    source: MlsWire;
    eventId: string;
    relays: string[];
    wrapKey?: { kemId: number; publicKey: Uint8Array };
  }[] = [];
  const hasAppDataDictionary = (state.groupContext.extensions as unknown as { extensionType?: number }[])
    .some((extension) => extension.extensionType === APP_DATA_DICTIONARY_EXT);
  const seenInvitees = new Set<string>();
  for (const invitee of invitees) {
    const normalized = invitee.toLowerCase();
    if (normalized === pubkey.toLowerCase() || seenInvitees.has(normalized)) continue;
    seenInvitees.add(normalized);
    const found = await fetchPeerKeyPackage(normalized, record.relays);
    if (!found) {
      throw new Error(`${normalized.slice(0, 12)} has no MLS key package yet. They need to open Groups once.`);
    }
    if (record.visibility === 'private' && found.source === 'paytaca') {
      throw new Error('Legacy Paytaca kind 30078 invites are only supported for open MLS groups');
    }
    if (hasAppDataDictionary && !found.keyPackage.leafNode.capabilities.extensions.includes(APP_DATA_DICTIONARY_EXT)) {
      throw new Error('This invitee uses a legacy MLS wallet. Create a legacy-compatible group to include them.');
    }
    const holder = credentialPubkeyHex(found.keyPackage.leafNode.credential);
    if (holder && holder !== normalized) {
      throw new Error('KeyPackage credential does not match invitee npub');
    }
    if (
      getGroupMembers(state).some((leaf) => sameSigKey(leaf.signaturePublicKey, found.keyPackage.leafNode.signaturePublicKey))
    ) {
      continue;
    }
    packages.push(found);
  }
  if (packages.length === 0) return record;
  // Add members one at a time so each welcome is addressed to the right member.
  let currentState = state;
  for (const pkg of packages) {
    await paceAfterCommit(findGroup(pubkey, nostrGroupIdHex));
    const recordForPkg = findGroup(pubkey, nostrGroupIdHex);
    if (recordForPkg) {
      if (pkg.source === 'paytaca') recordForPkg.paytacaDual = true;
      if (pkg.source === 'paytaca' || keyPackageIsPaytacaStyle(pkg.keyPackage)) {
        recordForPkg.preferNip44Exporter = true;
      }
      rememberGroup(pubkey, recordForPkg);
    }
    const step = await commitAddMember(currentState, pkg.keyPackage);
    const recipient = credentialPubkeyHex(pkg.keyPackage.leafNode.credential);
    if (!recipient) throw new Error('KeyPackage credential has no pubkey');
    const { impl } = await ensureMlsCrypto();
    const keyPackageRef = pkg.wrapKey
      ? await makeKeyPackageRef(pkg.keyPackage, impl.hash)
      : undefined;
    await publishCommit(
      pubkey,
      nostrGroupIdHex,
      currentState,
      step,
      {
        recipient,
        keyPackageEventId: pkg.eventId,
        relays: allowedRelays(pkg.relays),
        paytacaSource: pkg.source === 'paytaca',
        wrapKey: pkg.wrapKey?.publicKey,
        keyPackageRef,
      },
    );
    currentState = step.newState;
  }
  const updated = updateRecordFromState(pubkey, nostrGroupIdHex, currentState);
  if (!updated) throw new Error('MLS group not found');
  return updated;
}

export async function sendMlsMessage(
  pubkey: string,
  nostrGroupIdHex: string,
  text: string,
): Promise<MlsChatMessage> {
  const record = findGroup(pubkey, nostrGroupIdHex);
  if (!record) throw new Error('MLS group not found');
  const state = loadState(pubkey, nostrGroupIdHex);
  if (!state) throw new Error('MLS group state not found');
  await paceAfterCommit(record);
  const sentAt = Math.floor(Date.now() / 1000);
  const payload = groupMessagePayload(record, state, pubkey, text, sentAt);
  const sent = await encryptMlsMessage(state, payload);
  let published: Event[];
  if (record.visibility === 'private') {
    const others = record.memberPubKeys.filter((pk) => pk.toLowerCase() !== pubkey.toLowerCase());
    const recipients = others.length > 0 ? others : [pubkey];
    published = await wrapPrivateRumor(
      unsignedMlsRumor(pubkey, nostrGroupIdHex, sent.message),
      recipients,
    );
  } else {
    const useExporter = record.preferNip44Exporter || record.paytacaDual || record.wire === 'paytaca';
    published = [
      useExporter
        ? await buildKind445Nip44Exporter(sent.newState, sent.message, nostrGroupIdHex)
        : await buildKind445(sent.newState, sent.message, nostrGroupIdHex),
    ];
  }
  if (record.visibility !== 'private' && (record.paytacaDual || record.wire === 'paytaca')) {
    published.push(
      await signTemplate(
        buildPaytacaMlsEvent(
          sent.message,
          MLS_KIND_APP,
          record.mlsGroupIdHex,
          record.roomId,
          coalescedMemberPubKeys(sent.newState),
        ),
      ),
    );
  }
  saveState(pubkey, nostrGroupIdHex, sent.newState);
  if (published.length > 0) await publishEvents(groupRelays(record), published);
  return {
    id: published[0]?.id ?? bytesToHex(random32()),
    nostrGroupIdHex,
    from: pubkey,
    text,
    kind: KIND_CHAT,
    // Private wraps randomize their outer created_at over two days; the
    // sender's own message uses the real inner timestamp.
    at: record.visibility === 'private'
      ? sentAt
      : (published[0]?.created_at ?? sentAt),
    mine: true,
  };
}

function leafIndicesForPubkey(state: ClientState, pubkey: string): number[] {
  const want = pubkey.toLowerCase();
  const indices: number[] = [];
  for (let nodeIndex = 0; nodeIndex < state.ratchetTree.length; nodeIndex += 2) {
    const node = state.ratchetTree[nodeIndex];
    if (!node || node.nodeType !== nodeTypes.leaf) continue;
    if (credentialPubkeyHex(node.leaf.credential) === want) indices.push(nodeIndex / 2);
  }
  return indices;
}

export async function removeMlsMember(
  pubkey: string,
  nostrGroupIdHex: string,
  memberPubKey: string,
): Promise<MlsGroupRecord> {
  const record = findGroup(pubkey, nostrGroupIdHex);
  if (!record) throw new Error('MLS group not found');
  if (!record.adminPubKeys.includes(pubkey.toLowerCase())) {
    throw new Error('Only a group admin can remove members');
  }
  if (memberPubKey.toLowerCase() === pubkey.toLowerCase()) {
    throw new Error('Leave the group instead of removing yourself');
  }
  const state = loadState(pubkey, nostrGroupIdHex);
  if (!state) throw new Error('MLS group state not found');
  const { impl } = await ensureMlsCrypto();
  const removed = leafIndicesForPubkey(state, memberPubKey);
  if (removed.length === 0) throw new Error('That member is not in this group');
  await paceAfterCommit(record);
  const result = await createCommit({
    context: mlsContext(impl),
    state,
    extraProposals: removed.map((index) => ({
      proposalType: defaultProposalTypes.remove,
      remove: { removed: index },
    })),
  });
  await publishCommit(pubkey, nostrGroupIdHex, state, result);
  const updated = updateRecordFromState(pubkey, nostrGroupIdHex, result.newState);
  if (!updated) throw new Error('MLS group not found');
  return updated;
}

export async function leaveMlsGroup(pubkey: string, nostrGroupIdHex: string): Promise<void> {
  const record = findGroup(pubkey, nostrGroupIdHex);
  const state = loadState(pubkey, nostrGroupIdHex);
  if (record && state && record.memberPubKeys.length > 1) {
    await paceAfterCommit(record);
    const { impl } = await ensureMlsCrypto();
    const proposal = await createSelfRemoveProposal({ context: mlsContext(impl), state });
    if (record.visibility === 'private') {
      const others = record.memberPubKeys.filter((pk) => pk.toLowerCase() !== pubkey.toLowerCase());
      if (others.length > 0) {
        const wraps = await wrapPrivateRumor(
          unsignedMlsRumor(pubkey, nostrGroupIdHex, proposal.message),
          others,
        );
        if (wraps.length > 0) await publishEvents(groupRelays(record), wraps);
      }
    } else {
      const useExporter = record.preferNip44Exporter || record.paytacaDual || record.wire === 'paytaca';
      const event = useExporter
        ? await buildKind445Nip44Exporter(state, proposal.message, nostrGroupIdHex)
        : await buildKind445(state, proposal.message, nostrGroupIdHex);
      await publishEvents(groupRelays(record), [event]);
    }
  }
  deleteState(pubkey, nostrGroupIdHex);
  forgetGroupRecord(pubkey, nostrGroupIdHex);
}

interface JoinWelcomeResult {
  record: MlsGroupRecord;
  /** True only when this welcome created the group record for the first time. */
  fresh: boolean;
  /** True when a new group state was saved (new group or newer welcome epoch). */
  advanced: boolean;
}

async function joinMlsGroupFromWelcomeDetailed(
  pubkey: string,
  welcomeBytes: Uint8Array,
  opts?: { wire?: MlsWire; roomId?: string; visibility?: MlsVisibility },
): Promise<JoinWelcomeResult> {
  const { impl } = await ensureMlsCrypto();
  const msg = decodeMlsBytes(welcomeBytes);
  if (!msg || msg.wireformat !== wireformats.mls_welcome) {
    throw new Error('Expected an MLS Welcome message');
  }
  const current = await loadOrCreateKeyPackage(pubkey);
  const candidates = [current, ...loadArchivedKeyPackages(pubkey)];
  let state: ClientState | null = null;
  for (const bundle of candidates) {
    try {
      state = await joinGroup({
        context: mlsContext(impl),
        welcome: msg.welcome,
        keyPackage: bundle.publicPackage,
        privateKeys: bundle.privatePackage,
      });
      if (state) break;
    } catch {
      /* welcome may target a key package archived during an upgrade */
    }
  }
  if (!state) throw new Error('Welcome does not match any stored key package');
  // A Welcome can add any peer leaf; check all present account-identity proofs
  // before persisting the joined state (absent proofs stay accepted for Paytaca).
  for (const leaf of getGroupMembers(state)) {
    try {
      verifyPeerLeafAccountIdentityProof(leaf, CIPHERSUITE_NUMBER);
      verifyLeafMarmotV2Proofs(leaf, CIPHERSUITE_NUMBER, mlsSignatureScheme(CIPHERSUITE_NUMBER));
    } catch (e) {
      throw new Error(
        `Welcome contains an invalid peer account identity proof: ${e instanceof Error ? e.message : String(e)}`,
        { cause: e },
      );
    }
  }
  const mlsGroupIdHex = bytesToHex(state.groupContext.groupId);
  const existing = loadIndexSync(pubkey).find((r) => r.mlsGroupIdHex === mlsGroupIdHex);
  if (existing) {
    const previousState = loadState(pubkey, existing.nostrGroupIdHex);
    if (previousState && previousState.groupContext.epoch >= state.groupContext.epoch) {
      return { record: existing, fresh: false, advanced: false };
    }
  }
  const groupData = extractGroupData(state);
  const nostrGroupIdHex = groupData
    ? bytesToHex(groupData.nostrGroupId)
    : (existing?.nostrGroupIdHex ?? bytesToHex(random32()));
  const wire = opts?.wire ?? 'nip-ee';
  const record: MlsGroupRecord = existing ?? {
    nostrGroupIdHex,
    mlsGroupIdHex,
    name: groupData?.name || 'MLS Group',
    description: groupData?.description || '',
    relays: allowedRelays(groupData?.relays ?? []),
    adminPubKeys: groupData?.adminPubKeys ?? [],
    memberPubKeys: coalescedMemberPubKeys(state),
    ownerPubKey: pubkey,
    visibility: wire === 'paytaca'
      ? 'open'
      : (groupData?.visibility ?? opts?.visibility ?? 'private'),
    roomId: opts?.roomId || crypto.randomUUID(),
    wire,
    paytacaDual: wire === 'paytaca',
    preferNip44Exporter: wire === 'paytaca' || hasPaytacaStyleMember(state),
    createdAt: Math.floor(Date.now() / 1000),
  };
  if (groupData) {
    record.name = groupData.name || record.name;
    record.description = groupData.description;
    record.relays = allowedRelays(groupData.relays);
    if (groupData.adminPubKeys.length > 0) record.adminPubKeys = groupData.adminPubKeys;
    if (groupData.visibility) record.visibility = groupData.visibility;
  }
  record.memberPubKeys = coalescedMemberPubKeys(state);
  if (hasPaytacaStyleMember(state)) record.preferNip44Exporter = true;
  saveState(pubkey, record.nostrGroupIdHex, state);
  rememberGroup(pubkey, record);
  return { record, fresh: !existing, advanced: true };
}

export async function joinMlsGroupFromWelcome(
  pubkey: string,
  welcomeBytes: Uint8Array,
  opts?: { wire?: MlsWire; roomId?: string; visibility?: MlsVisibility },
): Promise<MlsGroupRecord> {
  return (await joinMlsGroupFromWelcomeDetailed(pubkey, welcomeBytes, opts)).record;
}

export interface ProcessedMlsMessage {
  kind: 'message' | 'commit' | 'rejected' | 'pending';
  newState?: ClientState;
  message?: {
    text: string;
    from: string;
    at?: number;
    kind?: number;
  };
}

export async function processMlsMessageForState(
  state: ClientState,
  mlsMsg: MlsMessage,
  adminPubKeys: string[],
  onAdd?: (kp: KeyPackage) => void,
): Promise<ProcessedMlsMessage> {
  if (
    mlsMsg.wireformat !== wireformats.mls_private_message &&
    mlsMsg.wireformat !== wireformats.mls_public_message
  ) {
    return { kind: 'rejected' };
  }
  try {
    const { impl } = await ensureMlsCrypto();
    const epoch = messageEpoch(mlsMsg);
    const addedKeyPackages: KeyPackage[] = [];
    const processed = await processMessage({
      context: mlsContext(impl),
      state,
      message: mlsMsg,
      callback: createMlsIncomingPolicy(state, adminPubKeys, (kp) => {
        addedKeyPackages.push(kp);
        onAdd?.(kp);
      }),
    });
    if ('actionTaken' in processed && processed.actionTaken === 'reject') {
      return { kind: 'rejected' };
    }
    if (!(await verifyAddedKeyPackages(state, processed.newState, addedKeyPackages))) {
      return { kind: 'rejected' };
    }
    if (processed.kind === 'applicationMessage') {
      const parsed = parseApplicationPayload(processed.message);
      let senderTree = processed.newState.ratchetTree;
      if (epoch !== null && epoch < state.groupContext.epoch) {
        const historical = state.historicalReceiverData.get(epoch);
        if (!historical) return { kind: 'rejected' };
        senderTree = historical.ratchetTree;
      }
      const from = authenticatedSender(
        processed.newState,
        processed.senderLeafIndex,
        parsed.from,
        senderTree,
      );
      const currentMembers = new Set(
        coalescedMemberPubKeys(processed.newState).map((pk) => pk.toLowerCase()),
      );
      if (!from || !currentMembers.has(from.toLowerCase())) {
        return { kind: 'rejected' };
      }
      return {
        kind: 'message',
        newState: processed.newState,
        message: {
          text: parsed.text,
          from,
          at: parsed.at,
          kind: parsed.kind,
        },
      };
    }
    return { kind: 'commit', newState: processed.newState };
  } catch {
    // An out-of-order event (for example a message from the new epoch that
    // arrived before its commit) is retried later instead of being marked
    // processed and dropped.
    return { kind: 'pending' };
  }
}

interface MlsApplyResult {
  message: MlsChatMessage | null;
  changed: boolean;
  pending?: boolean;
}

async function applyMlsMessage(
  pubkey: string,
  h: string,
  mlsMsg: MlsMessage,
  meta: { eventId: string; createdAt: number },
): Promise<MlsApplyResult> {
  const record = findGroup(pubkey, h);
  const state = loadState(pubkey, h);
  if (!record || !state) return { message: null, changed: false };
  if (loadProcessed(pubkey).has(meta.eventId)) return { message: null, changed: false };
  const result = await processMlsMessageForState(state, mlsMsg, record.adminPubKeys);
  if (result.kind === 'pending') {
    return { message: null, changed: false, pending: true };
  }
  markProcessed(pubkey, meta.eventId);
  if (result.kind === 'rejected' || !result.newState) {
    return { message: null, changed: false };
  }
  saveState(pubkey, h, result.newState);
  updateRecordFromState(pubkey, h, result.newState);
  if (result.kind === 'message' && result.message) {
    return {
      message: {
        id: meta.eventId,
        nostrGroupIdHex: h,
        from: result.message.from,
        text: result.message.text,
        kind: result.message.kind ?? KIND_CHAT,
        at: result.message.at ?? meta.createdAt,
        mine: result.message.from.toLowerCase() === pubkey.toLowerCase(),
      },
      changed: false,
    };
  }
  const updated = findGroup(pubkey, h);
  if (updated) {
    updated.lastCommitAt = Math.max(updated.lastCommitAt ?? 0, meta.createdAt);
    rememberGroup(pubkey, updated);
  }
  return { message: null, changed: true };
}

export async function processMlsGroupEvent(
  pubkey: string,
  event: { id: string; kind: number; content: string; tags: string[][]; created_at: number },
): Promise<{ message: MlsChatMessage | null; changed: boolean; pending?: boolean }> {
  if (event.kind !== KIND_GROUP_EVENT) return { message: null, changed: false };
  const h = event.tags.find((t) => t[0] === 'h')?.[1];
  if (!h) return { message: null, changed: false };
  const record = findGroup(pubkey, h);
  const state = loadState(pubkey, h);
  if (!record || !state) return { message: null, changed: false };
  if (loadProcessed(pubkey).has(event.id)) return { message: null, changed: false };
  let mlsMsg: MlsMessage | null;
  try {
    mlsMsg = await decryptKind445Content(
      state,
      event.content,
      historicalExporterSecrets(pubkey, h, state),
    );
  } catch {
    return { message: null, changed: false, pending: true };
  }
  if (!mlsMsg) return { message: null, changed: false, pending: true };
  return applyMlsMessage(pubkey, h, mlsMsg, { eventId: event.id, createdAt: event.created_at });
}

interface MlsIngestResult {
  joined?: MlsGroupRecord;
  message?: MlsChatMessage;
  changed?: boolean;
  pending?: boolean;
}

async function tryOpenPqWelcome(
  pubkey: string,
  welcomeV1: Uint8Array,
): Promise<{ mlsWelcomeBytes: Uint8Array; hasRatchetTree: boolean } | null> {
  const { impl } = await ensureMlsCrypto();
  const current = await loadOrCreateKeyPackage(pubkey);
  const candidates = [current, ...loadArchivedKeyPackages(pubkey)];
  for (const bundle of candidates) {
    if (!bundle.wrapSk || !bundle.wrapPk) continue;
    try {
      const keyPackageRef = await makeKeyPackageRef(bundle.publicPackage, impl.hash);
      const opened = await decryptMarmotPqWelcomeV1({
        welcomeV1,
        wrapSecret: bundle.wrapSk,
        wrapPubkey: bundle.wrapPk,
        recipientPubkey: hexToBytes(pubkey),
        keyPackageRef,
        deliveryKind: 1,
      });
      return opened;
    } catch {
      /* try the next retained key package */
    }
  }
  return null;
}

async function ingestGiftWrap(pubkey: string, event: Event): Promise<MlsIngestResult> {
  if (loadProcessed(pubkey).has(event.id)) return {};
  let rumor: Rumor;
  try {
    rumor = await unwrapGift(event);
  } catch {
    return {};
  }
  if (rumor.kind === KIND_PQ_WELCOME) {
    const signer = pqWelcomeSignerFromWindow();
    if (!signer) return {};
    let gift;
    try {
      gift = await unwrapPqWelcomeGiftWrap({ wrap: event, recipientPubkey: pubkey, signer });
    } catch {
      markProcessed(pubkey, event.id);
      return {};
    }
    const opened = await tryOpenPqWelcome(pubkey, gift.welcomeV1);
    if (!opened) {
      // Addressed to a sibling device or a superseded KeyPackage: drop cleanly.
      markProcessed(pubkey, event.id);
      return {};
    }
    const { record: joined, fresh, advanced } = await joinMlsGroupFromWelcomeDetailed(
      pubkey,
      opened.mlsWelcomeBytes,
      { wire: 'nip-ee', visibility: 'open' },
    );
    if (!advanced) {
      markProcessed(pubkey, event.id);
      return {};
    }
    if (fresh) rememberGroup(pubkey, joined);
    markProcessed(pubkey, event.id);
    return { joined };
  }
  if (rumor.kind === KIND_WELCOME) {
    const bytes = mlsContentBytes(rumor);
    const { record: joined, fresh, advanced } = await joinMlsGroupFromWelcomeDetailed(pubkey, bytes);
    if (!advanced) {
      markProcessed(pubkey, event.id);
      return {};
    }
    if (fresh) {
      // OPTN marks gift-wrapped NIP-EE welcomes private; our own welcomes carry
      // an encrypted visibility tag so open-group invitees know to use 445.
      let visibility: MlsVisibility = joined.preferNip44Exporter ? 'open' : 'private';
      const tagVisibility = rumor.tags.find((t) => t[0] === 'visibility')?.[1];
      if (tagVisibility === 'open' || tagVisibility === 'private') {
        visibility = tagVisibility;
      }
      if (joined.visibility !== visibility) {
        joined.visibility = visibility;
        rememberGroup(pubkey, joined);
      }
    }
    markProcessed(pubkey, event.id);
    return { joined };
  }
  if (rumor.kind === KIND_GROUP_EVENT) {
    const h = rumor.tags.find((t) => t[0] === 'h')?.[1];
    if (!h) {
      markProcessed(pubkey, event.id);
      return {};
    }
    const record = findGroup(pubkey, h);
    if (!record) {
      // A wrap can arrive before the welcome or record; keep it retryable.
      return { pending: true };
    }
    if (rumor.pubkey.toLowerCase() === pubkey.toLowerCase()) {
      markProcessed(pubkey, event.id);
      return {};
    }
    if (!/^[0-9a-f]+$/i.test(rumor.content)) {
      markProcessed(pubkey, event.id);
      return {};
    }
    let mlsMsg: MlsMessage | null;
    try {
      mlsMsg = decodeMlsBytes(hexToBytes(rumor.content));
    } catch {
      mlsMsg = null;
    }
    if (!mlsMsg) {
      markProcessed(pubkey, event.id);
      return {};
    }
    const out = await applyMlsMessage(pubkey, h, mlsMsg, {
      eventId: event.id,
      createdAt: rumor.created_at,
    });
    return {
      message: out.message ?? undefined,
      changed: out.changed,
      pending: out.pending,
    };
  }
  markProcessed(pubkey, event.id);
  return {};
}

export async function handlePaytacaEnvelope(
  pubkey: string,
  evt: Event,
): Promise<MlsIngestResult> {
  if (evt.kind !== KIND_PAYTACA_ENVELOPE) return {};
  if (
    typeof evt.content !== 'string'
    || evt.content.length > MAX_PAYTACA_ENVELOPE_CHARS
    || !eventTagsWithinLimits(evt.tags)
  ) {
    return {};
  }
  if (!verifyEvent(evt)) return {};
  const decoded = decodeMlsEventContent(evt.content);
  if (!decoded.bytes) return {};
  const mlsMsg = decodeMlsBytes(decoded.bytes);
  if (!mlsMsg) return {};
  const h = evt.tags.find((t) => t[0] === 'h')?.[1] ?? '';
  if (mlsMsg.wireformat === wireformats.mls_welcome || decoded.kind === MLS_KIND_WELCOME) {
    const { record: joined, fresh, advanced } = await joinMlsGroupFromWelcomeDetailed(
      pubkey,
      decoded.bytes,
      {
        wire: 'paytaca',
        roomId: evt.tags.find((t) => t[0] === 'r')?.[1] || '',
      },
    );
    markProcessed(pubkey, evt.id);
    if (!advanced) return {};
    if (fresh) {
      joined.wire = 'paytaca';
      joined.paytacaDual = true;
      joined.visibility = 'open';
      joined.preferNip44Exporter = true;
    }
    if (!joined.roomId) {
      joined.roomId = evt.tags.find((t) => t[0] === 'r')?.[1] || crypto.randomUUID();
    }
    rememberGroup(pubkey, joined);
    return { joined };
  }
  const record = loadIndexSync(pubkey).find(
    (g) => g.mlsGroupIdHex === h || g.nostrGroupIdHex === h,
  );
  if (!record) return { pending: true };
  if (record.visibility === 'private') {
    markProcessed(pubkey, evt.id);
    return {};
  }
  const out = await applyMlsMessage(pubkey, record.nostrGroupIdHex, mlsMsg, {
    eventId: evt.id,
    createdAt: evt.created_at,
  });
  return {
    message: out.message ?? undefined,
    changed: out.changed,
    pending: out.pending,
  };
}

export async function refetchMlsInbox(
  pubkey: string,
): Promise<{ groups: MlsGroupRecord[]; messages: MlsChatMessage[] }> {
  const relays = allowedRelays();
  const inboxPool = getPool('inbox');
  const groupPool = getPool('group');
  const messages: MlsChatMessage[] = [];
  const giftWraps = await inboxPool
    .querySync(relays, { kinds: [1059], '#p': [pubkey] }, queryAuthParams(6000))
    .catch(() => [] as Event[]);
  let pendingWraps = giftWraps;
  for (let pass = 0; pass < 6 && pendingWraps.length > 0; pass++) {
    const next: Event[] = [];
    let progressed = false;
    for (const wrap of pendingWraps) {
      if (loadProcessed(pubkey).has(wrap.id)) continue;
      try {
        const result = await ingestGiftWrap(pubkey, wrap);
        if (result.message) messages.push(result.message);
        if (result.joined || result.message || result.changed) progressed = true;
        if (!loadProcessed(pubkey).has(wrap.id)) next.push(wrap);
      } catch {
        next.push(wrap);
      }
    }
    pendingWraps = next;
    if (!progressed) break;
  }
  const groupsAfterWraps = loadIndexSync(pubkey);
  const paytacaGroupMlsIds = groupsAfterWraps
    .filter((g) => g.visibility !== 'private' && (g.paytacaDual || g.wire === 'paytaca'))
    .map((g) => g.mlsGroupIdHex);
  const envelopeQueries: Promise<Event[]>[] = [
    inboxPool
      .querySync(relays, paytacaEnvelopeInboxFilter(pubkey), queryAuthParams(6000))
      .catch(() => [] as Event[]),
  ];
  if (paytacaGroupMlsIds.length > 0) {
    envelopeQueries.push(
      groupPool
        .querySync(
          relays,
          paytacaEnvelopeGroupFilter(paytacaGroupMlsIds),
          queryAuthParams(6000),
        )
        .catch(() => [] as Event[]),
    );
  }
  const envelopeMap = new Map<string, Event>();
  for (const list of await Promise.all(envelopeQueries)) {
    for (const evt of list) envelopeMap.set(evt.id, evt);
  }
  const envelopeEvents = [...envelopeMap.values()].sort(
    (a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
  );
  let pendingEnvelopes = envelopeEvents;
  for (let pass = 0; pass < 6 && pendingEnvelopes.length > 0; pass++) {
    const next: Event[] = [];
    let progressed = false;
    for (const evt of pendingEnvelopes) {
      if (loadProcessed(pubkey).has(evt.id)) continue;
      try {
        const result = await handlePaytacaEnvelope(pubkey, evt);
        if (result.message) messages.push(result.message);
        if (result.joined || result.message || result.changed) progressed = true;
        if (!loadProcessed(pubkey).has(evt.id)) next.push(evt);
      } catch {
        next.push(evt);
      }
    }
    pendingEnvelopes = next;
    if (!progressed) break;
  }
  const groups = loadIndexSync(pubkey);
  const openGroupIds = groups
    .filter((g) => g.visibility === 'open')
    .map((g) => g.nostrGroupIdHex);
  if (openGroupIds.length > 0) {
    const groupEvents = await groupPool
      .querySync(relays, { kinds: [KIND_GROUP_EVENT], '#h': openGroupIds }, queryAuthParams(6000))
      .catch(() => [] as Event[]);
    groupEvents.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
    let pending = groupEvents;
    for (let pass = 0; pass < 4 && pending.length > 0; pass++) {
      const next: Event[] = [];
      let progressed = false;
      for (const event of pending) {
        if (loadProcessed(pubkey).has(event.id)) continue;
        const out = await processMlsGroupEvent(pubkey, event);
        if (out.message) messages.push(out.message);
        if (out.changed) progressed = true;
        if (!loadProcessed(pubkey).has(event.id)) next.push(event);
      }
      pending = next;
      if (!progressed) break;
    }
  }
  return { groups: loadIndexSync(pubkey), messages };
}

export function subscribeMls(pubkey: string, callbacks: MlsSessionCallbacks): () => void {
  let closed = false;
  const closers: { close: (reason?: string) => void }[] = [];
  const groupIds = new Set<string>();
  const paytacaGroupIds = new Set<string>();
  const pool = getPool('group');
  const inboxPool = getPool('inbox');
  const relays = allowedRelays();

  const report = (error: unknown) => {
    callbacks.onError?.(error instanceof Error ? error : new Error(String(error)));
  };

  const subscribeGroup = (group: MlsGroupRecord) => {
    if (closed || group.visibility !== 'open' || groupIds.has(group.nostrGroupIdHex)) return;
    groupIds.add(group.nostrGroupIdHex);
    const closer = pool.subscribeMany(
      allowedRelays(group.relays),
      { kinds: [KIND_GROUP_EVENT], '#h': [group.nostrGroupIdHex] },
      {
        onauth: signRelayAuthTemplate,
        onevent: (event) => {
          const handle = (attempt: number) => {
            void processMlsGroupEvent(pubkey, event)
              .then((out) => {
                if (closed) return;
                if (out.message) callbacks.onMessage?.(out.message);
                if (out.message || out.changed) {
                  callbacks.onGroupsChanged?.(loadIndexSync(pubkey));
                }
                if (out.pending && attempt < 5 && !loadProcessed(pubkey).has(event.id)) {
                  setTimeout(() => { if (!closed) handle(attempt + 1); }, 800);
                }
              })
              .catch(report);
          };
          handle(0);
        },
      },
    );
    closers.push(closer);
  };

  function handlePaytacaEvent(event: Event, attempt: number): void {
    void handlePaytacaEnvelope(pubkey, event)
      .then((result) => {
        if (closed) return;
        if (result.joined) {
          if (result.joined.visibility === 'open') subscribeGroup(result.joined);
          subscribePaytacaGroup(result.joined);
        }
        if (result.joined || result.message || result.changed) {
          callbacks.onGroupsChanged?.(loadIndexSync(pubkey));
        }
        if (result.message) callbacks.onMessage?.(result.message);
        if (result.pending && attempt < 5 && !loadProcessed(pubkey).has(event.id)) {
          setTimeout(() => { if (!closed) handlePaytacaEvent(event, attempt + 1); }, 800);
        }
      })
      .catch(() => {
        if (!closed && attempt < 5 && !loadProcessed(pubkey).has(event.id)) {
          setTimeout(() => { if (!closed) handlePaytacaEvent(event, attempt + 1); }, 800);
        }
      });
  }

  function subscribePaytacaGroup(group: MlsGroupRecord): void {
    if (
      closed
      || group.visibility === 'private'
      || (!group.paytacaDual && group.wire !== 'paytaca')
      || paytacaGroupIds.has(group.nostrGroupIdHex)
    ) {
      return;
    }
    paytacaGroupIds.add(group.nostrGroupIdHex);
    const closer = pool.subscribeMany(
      allowedRelays(group.relays),
      { kinds: [KIND_PAYTACA_ENVELOPE], '#h': [group.mlsGroupIdHex] },
      {
        onauth: signRelayAuthTemplate,
        onevent: (event) => handlePaytacaEvent(event, 0),
      },
    );
    closers.push(closer);
  }

  const pendingInbox = new Map<string, Event>();
  const handleInbox = (event: Event, attempt: number) => {
    void ingestGiftWrap(pubkey, event)
      .then((result) => {
        if (closed) return;
        if (result.pending && !loadProcessed(pubkey).has(event.id)) {
          pendingInbox.set(event.id, event);
        } else {
          pendingInbox.delete(event.id);
        }
        if (result.joined && result.joined.visibility === 'open') {
          subscribeGroup(result.joined);
        }
        if (result.joined || result.message || result.changed) {
          callbacks.onGroupsChanged?.(loadIndexSync(pubkey));
        }
        if (result.message) callbacks.onMessage?.(result.message);
        if (result.joined || result.changed) {
          // Retry wraps that arrived before their welcome or epoch commit.
          for (const [id, pendingEvent] of [...pendingInbox]) {
            if (id === event.id) continue;
            void ingestGiftWrap(pubkey, pendingEvent)
              .then((pendingResult) => {
                if (closed) return;
                if (!pendingResult.pending && loadProcessed(pubkey).has(pendingEvent.id)) {
                  pendingInbox.delete(id);
                }
                if (pendingResult.joined || pendingResult.message || pendingResult.changed) {
                  callbacks.onGroupsChanged?.(loadIndexSync(pubkey));
                }
                if (pendingResult.message) callbacks.onMessage?.(pendingResult.message);
              })
              .catch(() => {
                /* remains pending for the next retry */
              });
          }
        }
        if (result.pending && attempt < 5 && !loadProcessed(pubkey).has(event.id)) {
          setTimeout(() => { if (!closed) handleInbox(event, attempt + 1); }, 800);
        }
      })
      .catch(() => {
        if (!closed && attempt < 5 && !loadProcessed(pubkey).has(event.id)) {
          setTimeout(() => { if (!closed) handleInbox(event, attempt + 1); }, 800);
        }
      });
  };
  const inbox = inboxPool.subscribeMany(
    relays,
    { kinds: [1059], '#p': [pubkey] },
    {
      onauth: signRelayAuthTemplate,
      onevent: (event) => handleInbox(event, 0),
    },
  );
  closers.push(inbox);
  const envelopeInbox = inboxPool.subscribeMany(
    relays,
    { kinds: [KIND_PAYTACA_ENVELOPE], '#p': [pubkey] },
    {
      onauth: signRelayAuthTemplate,
      onevent: (event) => handlePaytacaEvent(event, 0),
    },
  );
  closers.push(envelopeInbox);
  for (const group of loadIndexSync(pubkey)) {
    subscribeGroup(group);
    subscribePaytacaGroup(group);
  }

  return () => {
    closed = true;
    for (const closer of closers) {
      try {
        closer.close();
      } catch {
        /* ignore */
      }
    }
    closers.length = 0;
  };
}

// Keep nodeTypes referenced for tooling that inspects ratchet trees.
export function leafCountForPubkey(state: ClientState, pubkey: string): number {
  let count = 0;
  for (const node of state.ratchetTree) {
    if (!node || node.nodeType !== nodeTypes.leaf) continue;
    if (credentialPubkeyHex(node.leaf.credential) === pubkey.toLowerCase()) count++;
  }
  return count;
}
