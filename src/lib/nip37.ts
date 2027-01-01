// NIP-37 Draft Wraps.
//
// Kind 31234 stores NIP-44-encrypted unsigned draft events addressed to the
// author. Kind 1234 stores encrypted checkpoints under an `a` tag. Kind 10013
// carries the author's preferred private-content relay list encrypted in the
// event content.

import {
  getEventHash,
  verifyEvent,
  type Event,
  type EventTemplate,
  type UnsignedEvent,
} from 'nostr-tools';
import type { Nip44Signer } from './giftwrap';

export const DRAFT_WRAP_KIND = 31234;
export const DRAFT_CHECKPOINT_KIND = 1234;
export const PRIVATE_RELAY_LIST_KIND = 10013;
export const DRAFT_DEFAULT_EXPIRATION_SECONDS = 90 * 24 * 60 * 60;

export interface DraftWrapOptions {
  identifier: string;
  createdAt?: number;
  expiration?: number;
  deleted?: boolean;
  checkpoint?: boolean;
}

export interface DraftWrapResult {
  identifier: string;
  kind: number;
  createdAt: number;
  expiration?: number;
  deleted: boolean;
  draft: UnsignedEvent | null;
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function validateDraftEvent(value: unknown): UnsignedEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Draft payload is not an event object');
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.kind !== 'number' || !Number.isInteger(obj.kind) || obj.kind < 0) {
    throw new Error('Draft event kind is invalid');
  }
  if (typeof obj.created_at !== 'number' || !Number.isFinite(obj.created_at)) {
    throw new Error('Draft event created_at is invalid');
  }
  if (typeof obj.content !== 'string') throw new Error('Draft event content is invalid');
  if (typeof obj.pubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(obj.pubkey)) {
    throw new Error('Draft event pubkey is invalid');
  }
  if (!Array.isArray(obj.tags) || !obj.tags.every((t) =>
    Array.isArray(t) && t.every((cell) => typeof cell === 'string'))) {
    throw new Error('Draft event tags are invalid');
  }
  const draft: UnsignedEvent = {
    kind: obj.kind,
    created_at: obj.created_at,
    content: obj.content,
    pubkey: obj.pubkey.toLowerCase(),
    tags: obj.tags as string[][],
  };
  if (draft.kind === DRAFT_WRAP_KIND) throw new Error('Draft wraps cannot nest another draft wrap');
  return draft;
}

async function signTemplate(signer: Nip44Signer, template: EventTemplate): Promise<Event> {
  const pubkey = (await signer.getPublicKey()).toLowerCase();
  const unsigned: UnsignedEvent = { ...template, pubkey };
  const signed = await signer.signEvent({ ...unsigned, id: getEventHash(unsigned) });
  if (!signed || !verifyEvent(signed)) throw new Error('Signer returned an invalid signed event');
  if (signed.pubkey.toLowerCase() !== pubkey) throw new Error('Signer pubkey mismatch');
  return signed;
}

function normalizeIdentifier(identifier: string): string {
  const value = identifier.trim();
  if (!value || value.length > 128) throw new Error('Draft identifier must be 1 to 128 characters');
  return value;
}

/** Signed kind 31234 draft wrap. `deleted: true` creates a blanked tombstone. */
export async function createDraftWrap(
  draft: UnsignedEvent,
  signer: Nip44Signer,
  options: DraftWrapOptions,
): Promise<Event> {
  if (!signer?.nip44?.encrypt) throw new Error('Signer does not support NIP-44 encryption');
  const identifier = normalizeIdentifier(options.identifier);
  const selfPubkey = await signer.getPublicKey();
  const validDraft = validateDraftEvent(draft);
  if (validDraft.pubkey.toLowerCase() !== selfPubkey.toLowerCase()) {
    throw new Error('Draft must belong to the active signer');
  }
  const createdAt = options.createdAt ?? nowSec();
  const expiration = options.expiration ?? createdAt + DRAFT_DEFAULT_EXPIRATION_SECONDS;
  if (!Number.isFinite(createdAt) || !Number.isFinite(expiration) || expiration <= createdAt) {
    throw new Error('Draft expiration must be after created_at');
  }

  let content = '';
  if (!options.deleted) {
    content = await signer.nip44.encrypt(selfPubkey, JSON.stringify(validDraft));
  }

  const tags: string[][] = [
    ['d', identifier],
    ['k', String(validDraft.kind)],
    ['expiration', String(expiration)],
  ];
  if (options.checkpoint) {
    const checkpointContent = options.deleted
      ? ''
      : await signer.nip44.encrypt(selfPubkey, JSON.stringify(validDraft));
    const parent = `31234:${selfPubkey.toLowerCase()}:${identifier}`;
    return signTemplate(signer, {
      kind: DRAFT_CHECKPOINT_KIND,
      created_at: createdAt,
      tags: [['a', parent]],
      content: checkpointContent,
    });
  }

  return signTemplate(signer, {
    kind: DRAFT_WRAP_KIND,
    created_at: createdAt,
    tags,
    content,
  });
}

/** Decrypt and validate a kind 31234 draft wrap authored by the active signer. */
export async function decryptDraftWrap(
  event: Event,
  signer: Nip44Signer,
): Promise<DraftWrapResult> {
  if (event.kind !== DRAFT_WRAP_KIND) {
    throw new Error(`Expected kind ${DRAFT_WRAP_KIND}, got ${event.kind}`);
  }
  if (!verifyEvent(event)) throw new Error('Draft wrap signature is invalid');
  const selfPubkey = (await signer.getPublicKey()).toLowerCase();
  if (event.pubkey.toLowerCase() !== selfPubkey) {
    throw new Error('Draft wrap is not authored by the active signer');
  }
  const identifier = event.tags.find((t) => t[0] === 'd')?.[1];
  const kTag = event.tags.find((t) => t[0] === 'k')?.[1];
  const expirationTag = event.tags.find((t) => t[0] === 'expiration')?.[1];
  if (!identifier) throw new Error('Draft wrap is missing its d tag');
  if (!kTag || !/^\d+$/.test(kTag)) throw new Error('Draft wrap is missing a valid k tag');
  const expiration = expirationTag && /^\d+$/.test(expirationTag) ? Number(expirationTag) : undefined;

  if (!event.content) {
    return {
      identifier,
      kind: Number(kTag),
      createdAt: event.created_at,
      expiration,
      deleted: true,
      draft: null,
    };
  }
  if (!signer.nip44?.decrypt) throw new Error('Signer does not support NIP-44 decryption');
  const plaintext = await signer.nip44.decrypt(selfPubkey, event.content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new Error('Draft wrap content is not valid JSON');
  }
  const draft = validateDraftEvent(parsed);
  if (draft.kind !== Number(kTag)) throw new Error('Draft kind does not match k tag');
  return {
    identifier,
    kind: draft.kind,
    createdAt: event.created_at,
    expiration,
    deleted: false,
    draft,
  };
}

export function isDraftWrapExpired(event: Pick<Event, 'tags'>, now = nowSec()): boolean {
  const value = event.tags.find((t) => t[0] === 'expiration')?.[1];
  if (!value || !/^\d+$/.test(value)) return false;
  return Number(value) <= now;
}

/** Signed kind 10013 private relay list (relay tags encrypted in content). */
export async function createPrivateRelayList(
  relays: string[],
  signer: Nip44Signer,
): Promise<Event> {
  if (!signer?.nip44?.encrypt) throw new Error('Signer does not support NIP-44 encryption');
  const clean = [...new Set(relays.map((r) => r.trim()).filter((r) => /^wss:\/\/[^\s]+$/i.test(r)))];
  if (clean.length === 0) throw new Error('At least one wss:// relay is required');
  const selfPubkey = await signer.getPublicKey();
  const privateTags = clean.map((relay) => ['relay', relay]);
  const content = await signer.nip44.encrypt(selfPubkey, JSON.stringify(privateTags));
  return signTemplate(signer, {
    kind: PRIVATE_RELAY_LIST_KIND,
    created_at: nowSec(),
    tags: [],
    content,
  });
}

export async function decryptPrivateRelayList(
  event: Event,
  signer: Nip44Signer,
): Promise<string[]> {
  if (event.kind !== PRIVATE_RELAY_LIST_KIND) {
    throw new Error(`Expected kind ${PRIVATE_RELAY_LIST_KIND}, got ${event.kind}`);
  }
  if (!verifyEvent(event)) throw new Error('Private relay list signature is invalid');
  const selfPubkey = (await signer.getPublicKey()).toLowerCase();
  if (event.pubkey.toLowerCase() !== selfPubkey) {
    throw new Error('Private relay list is not authored by the active signer');
  }
  if (!signer.nip44?.decrypt) throw new Error('Signer does not support NIP-44 decryption');
  const plaintext = await signer.nip44.decrypt(selfPubkey, event.content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new Error('Private relay list content is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new Error('Private relay list is not an array');
  const relays: string[] = [];
  for (const item of parsed) {
    if (!Array.isArray(item) || item[0] !== 'relay' || typeof item[1] !== 'string') continue;
    if (/^wss:\/\/[^\s]+$/i.test(item[1]) && !relays.includes(item[1])) relays.push(item[1]);
  }
  return relays;
}
