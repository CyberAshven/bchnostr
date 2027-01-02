// NIP-17 private direct messages (1:1 DMs), matching OPTN Wallet and Paytaca.
//
// Wire format from OPTN `src/platform/desktop/nostr/chat.ts` and Paytaca
// `src/wallet/nostr.ts` / `src/wallet/nostr-room-wrap.js`:
//
//   rumor — unsigned kind 14, pubkey = sender, p tag for every member other
//           than the sender, optional subject / e (replyTo) / edit (editOf),
//           id = canonical event hash
//   seal  — kind 13 signed by the sender, tags [] (plus ["n", senderEncryptionKey]
//           when a NIP-4E sender uses an encryption key separate from the
//           signing identity), created_at randomized in the past two days,
//           content = NIP-44(senderEncryption -> recipientEncryption, rumor JSON)
//   wrap  — kind 1059 signed by a throwaway key, created_at randomized in the
//           past two days, tags [["p", recipient]] (+ ["self"] on the sender's
//           copy), content = NIP-44(throwaway -> recipientEncryption, seal JSON)
//
// NIP-4E compatibility (draft, nostr-protocol/nips PR #1647 and NIP-17 PR
// #2361): kind 10044 events announce ["n", encryption-pubkey] for an identity.
// Sending looks up a recipient's encryption key and falls back to the identity
// key; receiving accepts an ["n", encryption-pubkey] tag in the seal while
// still authenticating the rumor against the seal's signing identity. This
// client does not publish kind 10044 or device-key events yet.
//
// The sender gets a copy addressed to themselves (nostr-tools wrapManyEvents
// and Paytaca's wrapManyEventsForRoom) so sent history is recovered through
// the #p filter. Paytaca also makes a self-signed archive wrap, which this
// reader accepts because the wrap signature and seal check are the same.
//
// Signing and NIP-44 encryption go through the active signer so nsec, NIP-07,
// NIP-46 and WizardConnect identities work without exporting private keys.

import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  nip44,
  verifyEvent,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools';
import { GIFT_WRAP_KIND, SEAL_KIND, type Nip44Signer, type Rumor } from './giftwrap';
import { isRelayAllowed } from './relayPolicy';

export const NIP17_RUMOR_KIND = 14;
export const NIP17_FILE_KIND = 15;
export const NIP17_REACTION_KIND = 7;
export const NIP17_READ_RECEIPT_EMOJI = '👀';
export const NIP17_DM_RELAY_LIST_KIND = 10050;
export const NIP17_ENCRYPTION_KEY_KIND = 10044;
export const NIP17_DISCOVERY_RELAYS: readonly string[] = ['wss://relay.paytaca.com'];

const TWO_DAYS = 2 * 24 * 60 * 60;
const HEX_PUBKEY_RE = /^[0-9a-f]{64}$/i;
const RELAY_URL_RE = /^wss:\/\/[^\s]+$/i;

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function randomPastTimestamp(): number {
  return nowSec() - Math.floor(Math.random() * TWO_DAYS);
}

function normalizePubkey(value: string, label: string): string {
  const trimmed = value.trim();
  if (!HEX_PUBKEY_RE.test(trimmed)) {
    throw new Error(`${label} must be a 64-character hex pubkey`);
  }
  return trimmed.toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringMatrix(value: unknown): value is string[][] {
  return Array.isArray(value) && value.every(
    (row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string'),
  );
}

function normalizeRelayUrls(relays: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of relays) {
    if (typeof raw !== 'string') continue;
    const url = raw.trim();
    if (!RELAY_URL_RE.test(url) || !isRelayAllowed(url) || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export interface CreateKind14Input {
  content: string;
  senderPubKey: string;
  members: string[];
  subject?: string | null;
  replyTo?: string;
  editOf?: string;
  createdAt?: number;
}

/** Unsigned kind 14 chat rumor, shaped exactly like OPTN and Paytaca input. */
export function createUnsignedKind14({
  content,
  senderPubKey,
  members,
  subject,
  replyTo,
  editOf,
  createdAt,
}: CreateKind14Input): Rumor {
  const sender = normalizePubkey(senderPubKey, 'sender pubkey');
  const tags: string[][] = [];
  const seen = new Set<string>();
  for (const member of members) {
    const pubkey = normalizePubkey(member, 'member pubkey');
    if (pubkey === sender || seen.has(pubkey)) continue;
    seen.add(pubkey);
    tags.push(['p', pubkey]);
  }
  if (subject !== undefined && subject !== null) tags.push(['subject', subject]);
  if (replyTo) tags.push(['e', replyTo]);
  if (editOf) tags.push(['edit', editOf]);

  const base: UnsignedEvent = {
    kind: NIP17_RUMOR_KIND,
    pubkey: sender,
    created_at: createdAt ?? nowSec(),
    content,
    tags,
  };
  return { ...base, id: getEventHash(base) };
}

export interface CreateReactionRumorInput {
  senderPubKey: string;
  targetMessageId: string;
  targetAuthorPubKey: string;
  emoji: string;
  /** Paytaca removal convention: content is `-<emoji>`. */
  remove?: boolean;
  createdAt?: number;
}

/** Unsigned kind-7 NIP-25 reaction rumor wrapped inside NIP-17, as Paytaca sends. */
export function createReactionRumor({
  senderPubKey,
  targetMessageId,
  targetAuthorPubKey,
  emoji,
  remove = false,
  createdAt,
}: CreateReactionRumorInput): Rumor {
  const sender = normalizePubkey(senderPubKey, 'sender pubkey');
  const author = normalizePubkey(targetAuthorPubKey, 'target author pubkey');
  if (typeof targetMessageId !== 'string' || !/^[0-9a-f]{64}$/i.test(targetMessageId)) {
    throw new Error('Reaction target message id must be 64 hex characters');
  }
  const clean = typeof emoji === 'string' ? emoji.trim() : '';
  if (!clean) throw new Error('Reaction emoji is required');
  if (clean.length > 64) throw new Error('Reaction emoji is too long');
  if (clean.startsWith('-')) throw new Error('Pass remove=true instead of a leading minus');
  const content = remove ? `-${clean}` : clean;
  const base: UnsignedEvent = {
    kind: NIP17_REACTION_KIND,
    pubkey: sender,
    created_at: createdAt ?? nowSec(),
    content,
    tags: [
      ['e', targetMessageId.toLowerCase(), '', author],
      ['p', author, ''],
      ['k', String(NIP17_RUMOR_KIND)],
    ],
  };
  return { ...base, id: getEventHash(base) };
}

export interface CreateReadReceiptRumorInput {
  /** The reader sending the receipt (and the rumor pubkey). */
  senderPubKey: string;
  /** Original sender of the read messages. */
  recipientPubKey: string;
  messageIds: string[];
  createdAt?: number;
}

/** Unsigned kind-7 "seen" (👀) rumor carrying one e tag per read message. */
export function createReadReceiptRumor({
  senderPubKey,
  recipientPubKey,
  messageIds,
  createdAt,
}: CreateReadReceiptRumorInput): Rumor {
  const sender = normalizePubkey(senderPubKey, 'reader pubkey');
  const recipient = normalizePubkey(recipientPubKey, 'original sender pubkey');
  const ids = [...new Set(
    (Array.isArray(messageIds) ? messageIds : [])
      .filter((id): id is string => typeof id === 'string' && /^[0-9a-f]{64}$/i.test(id))
      .map((id) => id.toLowerCase()),
  )];
  if (ids.length === 0) throw new Error('Read receipt needs at least one message id');
  const base: UnsignedEvent = {
    kind: NIP17_REACTION_KIND,
    pubkey: sender,
    created_at: createdAt ?? nowSec(),
    content: NIP17_READ_RECEIPT_EMOJI,
    tags: [
      ...ids.map((id) => ['e', id, '', recipient]),
      ['p', recipient, ''],
      ['k', String(NIP17_RUMOR_KIND)],
      ['nonotif', 'read-receipt'],
    ],
  };
  return { ...base, id: getEventHash(base) };
}

/** Unsigned wrapped kind-5 deletion rumor (Paytaca/OPTN use e + k=14 tags). */
export function createDeletionRumor(
  senderPubKey: string,
  messageId: string,
  createdAt = nowSec(),
): Rumor {
  const sender = normalizePubkey(senderPubKey, 'sender pubkey');
  const base: UnsignedEvent = {
    kind: 5,
    pubkey: sender,
    created_at: createdAt,
    content: '',
    tags: [['e', messageId], ['k', String(NIP17_RUMOR_KIND)]],
  };
  return { ...base, id: getEventHash(base) };
}

function parseSeal(value: unknown): Event {
  if (!isRecord(value)) throw new Error('seal is not an event object');
  if (value.kind !== SEAL_KIND) {
    throw new Error(`unexpected seal kind ${String(value.kind)}, expected ${SEAL_KIND}`);
  }
  if (
    typeof value.id !== 'string'
    || typeof value.sig !== 'string'
    || typeof value.pubkey !== 'string'
    || typeof value.content !== 'string'
    || typeof value.created_at !== 'number'
    || !isStringMatrix(value.tags)
  ) {
    throw new Error('seal event is malformed');
  }
  const seal = value as unknown as Event;
  if (!verifyEvent(seal)) throw new Error('seal signature is invalid');
  return seal;
}

function singleEncryptionTag(tags: string[][], label: string): string | null {
  const matches = tags.filter((tag) => tag[0] === 'n');
  if (matches.length === 0) return null;
  if (matches.length > 1) throw new Error(`${label} has multiple n tags`);
  const value = matches[0][1];
  if (typeof value !== 'string' || !HEX_PUBKEY_RE.test(value) || /^0+$/.test(value)) {
    throw new Error(`${label} n tag is invalid`);
  }
  return value.toLowerCase();
}

/**
 * Extract the NIP-4E encryption key from a kind-10044 event. Returns null when
 * the valid event does not announce an encryption key.
 */
export function parseKind10044EncryptionKey(event: Event): string | null {
  if (!event || event.kind !== NIP17_ENCRYPTION_KEY_KIND) {
    throw new Error(`unexpected event kind ${String(event?.kind)}, expected ${NIP17_ENCRYPTION_KEY_KIND}`);
  }
  if (!isStringMatrix(event.tags)) throw new Error('encryption key list tags are invalid');
  if (!verifyEvent(event)) throw new Error('encryption key list signature is invalid');
  return singleEncryptionTag(event.tags, 'encryption key list');
}

/** Extract a NIP-4E sender encryption key from a seal, or null when absent. */
export function parseSealEncryptionPubkey(seal: Pick<Event, 'tags'>): string | null {
  if (!isStringMatrix(seal.tags)) throw new Error('seal tags are invalid');
  return singleEncryptionTag(seal.tags, 'seal');
}

function parseRumor(value: unknown): Rumor {
  if (!isRecord(value)) throw new Error('rumor is not an event object');
  if (typeof value.kind !== 'number' || !Number.isFinite(value.kind)) {
    throw new Error('rumor kind is missing');
  }
  if (typeof value.pubkey !== 'string' || !HEX_PUBKEY_RE.test(value.pubkey)) {
    throw new Error('rumor pubkey is invalid');
  }
  if (typeof value.created_at !== 'number' || !Number.isFinite(value.created_at)) {
    throw new Error('rumor created_at is invalid');
  }
  if (typeof value.content !== 'string') throw new Error('rumor content is invalid');
  if (!isStringMatrix(value.tags)) throw new Error('rumor tags are invalid');

  const base: UnsignedEvent = {
    kind: value.kind,
    pubkey: value.pubkey.toLowerCase(),
    created_at: value.created_at,
    tags: value.tags,
    content: value.content,
  };
  const expectedId = getEventHash(base);
  if (value.id !== undefined && value.id !== expectedId) {
    throw new Error('rumor id does not match its fields');
  }
  return { ...base, id: expectedId };
}

async function createSeal(
  rumor: Rumor,
  senderPubkey: string,
  recipientPubkey: string,
  signer: Nip44Signer,
): Promise<Event> {
  const content = await signer.nip44.encrypt(recipientPubkey, JSON.stringify(rumor));
  const unsigned: UnsignedEvent = {
    kind: SEAL_KIND,
    created_at: randomPastTimestamp(),
    tags: [],
    content,
    pubkey: senderPubkey,
  };
  const signed = await signer.signEvent({ ...unsigned, id: getEventHash(unsigned) });
  if (!signed || signed.kind !== SEAL_KIND || typeof signed.pubkey !== 'string') {
    throw new Error('Signer returned an invalid seal event');
  }
  if (signed.pubkey.toLowerCase() !== senderPubkey) {
    throw new Error('Signer pubkey does not match the active identity');
  }
  if (!verifyEvent(signed)) throw new Error('Signer returned an invalid seal signature');
  return signed;
}

/** Resolve a NIP-4E encryption pubkey for an identity, or null to use the identity. */
export type Nip17EncryptionKeyResolver = (
  identityPubkey: string,
) => Promise<string | null | undefined> | string | null | undefined;

export interface CreateNip17WrapsOptions {
  /** Add a copy addressed to the sender (default true, like OPTN/Paytaca). */
  includeSelfCopy?: boolean;
  /** Add the Paytaca-style ['self'] tag to the sender copy (default true). */
  includeSelfTag?: boolean;
  /** Extra outer wrap tags (e.g. ['nonotif', 'read-receipt']). */
  wrapTags?: string[][];
  /**
   * Optional NIP-4E resolver for a recipient's kind-10044 encryption key.
   * Missing, invalid or failing lookups fall back to the identity key.
   */
  resolveEncryptionPubkey?: Nip17EncryptionKeyResolver;
}

/**
 * Build one NIP-59 gift wrap per recipient (plus the sender's own copy).
 * Fails explicitly if the signer lacks NIP-44 or signs as a different key.
 */
export async function createNip17GiftWraps(
  rumor: Rumor,
  signer: Nip44Signer,
  recipientPubKeys: string[],
  options: CreateNip17WrapsOptions = {},
): Promise<Event[]> {
  if (!signer?.nip44?.encrypt || !signer?.nip44?.decrypt) {
    throw new Error('This signer does not support NIP-44 encryption required for private messages.');
  }
  if (!recipientPubKeys || recipientPubKeys.length === 0) {
    throw new Error('At least one recipient is required.');
  }
  if (!HEX_PUBKEY_RE.test(rumor.pubkey)) throw new Error('Rumor pubkey is invalid');

  const senderPubkey = normalizePubkey(await signer.getPublicKey(), 'signer pubkey');
  if (rumor.pubkey.toLowerCase() !== senderPubkey) {
    throw new Error('Rumor pubkey does not match the active signer');
  }

  const includeSelfCopy = options.includeSelfCopy !== false;
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (pubkey: string) => {
    if (seen.has(pubkey)) return;
    seen.add(pubkey);
    ordered.push(pubkey);
  };
  if (includeSelfCopy) add(senderPubkey);
  for (const raw of recipientPubKeys) {
    add(normalizePubkey(raw, 'recipient pubkey'));
  }

  const resolveEncryptionPubkey = async (recipient: string): Promise<string> => {
    // The self copy stays on the sender's identity key so a signer that does
    // not hold a separate NIP-4E encryption key can still read its history.
    if (recipient === senderPubkey || !options.resolveEncryptionPubkey) return recipient;
    let resolved: unknown;
    try {
      resolved = await options.resolveEncryptionPubkey(recipient);
    } catch {
      return recipient;
    }
    if (typeof resolved !== 'string') return recipient;
    const key = resolved.trim().toLowerCase();
    if (!HEX_PUBKEY_RE.test(key) || /^0+$/.test(key)) return recipient;
    return key;
  };

  const wraps: Event[] = [];
  for (const recipient of ordered) {
    const encryptionPubkey = await resolveEncryptionPubkey(recipient);
    const seal = await createSeal(rumor, senderPubkey, encryptionPubkey, signer);
    const ephemeralKey = generateSecretKey();
    const wrapKey = nip44.v2.utils.getConversationKey(ephemeralKey, encryptionPubkey);
    const content = nip44.v2.encrypt(JSON.stringify(seal), wrapKey);
    // The public wrap p tag stays the recipient identity key (NIP-17 PR #2361).
    const tags: string[][] = [['p', recipient]];
    if (options.includeSelfTag !== false && recipient === senderPubkey) tags.push(['self']);
    if (Array.isArray(options.wrapTags)) {
      for (const tag of options.wrapTags) {
        if (Array.isArray(tag) && typeof tag[0] === 'string') tags.push([...tag]);
      }
    }
    wraps.push(finalizeEvent({
      kind: GIFT_WRAP_KIND,
      created_at: randomPastTimestamp(),
      tags,
      content,
    }, ephemeralKey));
  }
  return wraps;
}

export interface Nip44Decryptor {
  nip44: {
    decrypt(senderPubkey: string, ciphertext: string): Promise<string>;
  };
}

export interface UnwrappedNip17 {
  rumor: Rumor;
  sealPubkey: string;
  /** NIP-44 peer key used to open the seal: `n` tag when present, else seal signer. */
  sealEncryptionPubkey: string;
}

/**
 * Open a kind-1059 NIP-17 wrap addressed to the active signer.
 * Verifies the wrap signature, the seal signature, and that the inner rumor
 * sender is the seal signer (rejects a rumor claiming someone else's pubkey).
 * Accepts a NIP-4E `n` tag on the seal and uses that encryption key as the
 * NIP-44 peer while still authenticating the rumor against the seal signer.
 */
export async function unwrapNip17Wrap(wrap: Event, signer: Nip44Decryptor): Promise<UnwrappedNip17> {
  if (!signer?.nip44?.decrypt) {
    throw new Error('This signer does not support NIP-44 decryption required for private messages.');
  }
  if (!wrap || wrap.kind !== GIFT_WRAP_KIND) {
    throw new Error(`unexpected wrap kind ${String(wrap?.kind)}, expected ${GIFT_WRAP_KIND}`);
  }
  if (!isStringMatrix(wrap.tags)) throw new Error('gift wrap tags are invalid');
  if (!verifyEvent(wrap)) throw new Error('gift wrap signature is invalid');

  const sealedJson = await signer.nip44.decrypt(wrap.pubkey, wrap.content);
  let sealValue: unknown;
  try {
    sealValue = JSON.parse(sealedJson);
  } catch {
    throw new Error('gift wrap content is not valid JSON');
  }
  const seal = parseSeal(sealValue);

  const sealPubkey = seal.pubkey.toLowerCase();
  const sealEncryptionPubkey = parseSealEncryptionPubkey(seal) ?? sealPubkey;
  const rumorJson = await signer.nip44.decrypt(sealEncryptionPubkey, seal.content);
  let rumorValue: unknown;
  try {
    rumorValue = JSON.parse(rumorJson);
  } catch {
    throw new Error('seal content is not valid JSON');
  }
  const rumor = parseRumor(rumorValue);
  if (rumor.pubkey !== sealPubkey) {
    throw new Error(`rumor pubkey ${rumor.pubkey} does not match seal pubkey ${seal.pubkey}`);
  }
  return { rumor, sealPubkey, sealEncryptionPubkey };
}

/** Unsigned kind-10050 DM relay list template (Paytaca/OPTN field names). */
export function buildKind10050Template(
  relays: string[],
  createdAt = nowSec(),
): { kind: number; created_at: number; tags: string[][]; content: string } {
  const urls = normalizeRelayUrls(relays);
  if (urls.length === 0) throw new Error('DM relay list needs at least one relay URL');
  return {
    kind: NIP17_DM_RELAY_LIST_KIND,
    created_at: createdAt,
    tags: urls.map((url) => ['relay', url]),
    content: '',
  };
}

/** Sign a kind-10050 DM relay list with the active signer. */
export async function createKind10050(relays: string[], signer: Nip44Signer): Promise<Event> {
  const template = buildKind10050Template(relays);
  const pubkey = normalizePubkey(await signer.getPublicKey(), 'signer pubkey');
  const unsigned: UnsignedEvent = { ...template, pubkey };
  const signed = await signer.signEvent({ ...unsigned, id: getEventHash(unsigned) });
  if (!signed || signed.kind !== NIP17_DM_RELAY_LIST_KIND) {
    throw new Error('Signer returned an invalid DM relay list');
  }
  if (typeof signed.pubkey !== 'string' || signed.pubkey.toLowerCase() !== pubkey) {
    throw new Error('Signer pubkey does not match the active identity');
  }
  if (!verifyEvent(signed)) throw new Error('Signer returned an invalid DM relay list signature');
  return signed;
}

/** Extract the relay URLs from a verified kind-10050 event. */
export function parseKind10050(event: Event): string[] {
  if (!event || event.kind !== NIP17_DM_RELAY_LIST_KIND) {
    throw new Error(`unexpected event kind ${String(event?.kind)}, expected ${NIP17_DM_RELAY_LIST_KIND}`);
  }
  if (!isStringMatrix(event.tags)) throw new Error('DM relay list tags are invalid');
  if (!verifyEvent(event)) throw new Error('DM relay list signature is invalid');
  return normalizeRelayUrls(
    event.tags.filter((tag) => tag[0] === 'relay' && tag[1]).map((tag) => tag[1]),
  );
}

/** The other side of a 1:1 rumor from the active user's point of view. */
export function nip17ConversationPeer(
  rumor: Pick<Rumor, 'pubkey' | 'tags'>,
  myPubkey: string,
): string | null {
  const me = myPubkey.toLowerCase();
  const sender = rumor.pubkey.toLowerCase();
  if (sender !== me) return sender;
  const peer = rumor.tags.find(
    (tag) => tag[0] === 'p' && typeof tag[1] === 'string' && tag[1].toLowerCase() !== me,
  )?.[1];
  return peer ? peer.toLowerCase() : null;
}
