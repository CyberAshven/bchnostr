// Assemble the 1:1 direct-message inbox from legacy kind 4 events and NIP-17
// kind-1059 gift wraps. Legacy kind 4 messages are decrypted read-only and
// marked legacy; new messages are authenticated NIP-17 rumors.
//
// Supports the full Paytaca NIP-17 shared surface:
//   - kind 14 text with optional subject / e reply / edit tags
//   - kind 15 inline data or AES-GCM encrypted Blossom file rumors
//   - kind 7 wrapped emoji reactions (and `-emoji` removals)
//   - kind 7 wrapped 👀 read receipts
//   - kind 5 wrapped deletions (author-only)

import type { Event } from 'nostr-tools';
import { decryptLegacyDirectMessage, isSignerUnavailableError } from './directMessage';
import {
  nip17ConversationPeer,
  NIP17_READ_RECEIPT_EMOJI,
  NIP17_REACTION_KIND,
  unwrapNip17Wrap,
  type Nip44Decryptor,
} from './nip17';
import { parseKind15FileRumor, type Nip17FileInfo } from './nip17Media';
import type { Rumor } from './giftwrap';

export interface DmMessage {
  id: string;
  eventId: string;
  from: string;
  peer: string;
  content: string;
  created_at: number;
  legacy: boolean;
  kind: number;
  decrypted: boolean;
  /** Kind 14 optional metadata tags (Paytaca/OPTN). */
  replyTo?: string;
  editOf?: string;
  subject?: string;
  edited?: boolean;
  /** Kind 15 parsed file metadata. */
  file?: Nip17FileInfo;
}

export interface DmReaction {
  id: string;
  eventId: string;
  from: string;
  peer: string;
  targetId: string;
  emoji: string;
  created_at: number;
}

export interface DmReadReceipt {
  id: string;
  eventId: string;
  from: string;
  peer: string;
  messageIds: string[];
  created_at: number;
}

export interface DmInboxSigner {
  nip04?: { decrypt?: (senderPubkey: string, ciphertext: string) => Promise<string> };
  nip44?: { decrypt?: (senderPubkey: string, ciphertext: string) => Promise<string> };
}

export interface DmInboxCache {
  legacy: Map<string, DmMessage>;
  wraps: Map<string, Rumor>;
}

export interface OpenDmInboxInput {
  legacyEvents: Event[];
  giftWrapEvents: Event[];
  myPubkey: string;
  signer?: DmInboxSigner | null;
  cache: DmInboxCache;
}

export interface OpenDmInboxResult {
  messages: DmMessage[];
  reactions: DmReaction[];
  readReceipts: DmReadReceipt[];
  legacyFailures: number;
  error: string | null;
}

const SIGNER_UNAVAILABLE = 'Decryption stopped because the signer is unavailable. Reconnect the wallet and retry.';
const HEX_ID_RE = /^[0-9a-f]{64}$/i;

function tagValue(tags: readonly (readonly string[])[], name: string): string | undefined {
  const tag = tags.find((t) => Array.isArray(t) && t[0] === name);
  return tag && typeof tag[1] === 'string' ? tag[1] : undefined;
}

interface OpenedRumor {
  wrapId: string;
  rumor: Rumor;
}

/** Open kind 14/15/5/7 rumors from wraps, caching each wrap's rumor. */
async function openRumors(
  giftWrapEvents: Event[],
  signer: DmInboxSigner | null | undefined,
  cache: DmInboxCache,
): Promise<{ rumors: OpenedRumor[]; error: string | null }> {
  const rumors: OpenedRumor[] = [];
  for (const wrap of giftWrapEvents) {
    let rumor = cache.wraps.get(wrap.id);
    if (!rumor) {
      if (!signer?.nip44?.decrypt) {
        return {
          rumors,
          error: 'The signer does not support NIP-44 decryption required for private messages. Reconnect the wallet and retry.',
        };
      }
      try {
        const opened = await unwrapNip17Wrap(wrap, signer as unknown as Nip44Decryptor);
        rumor = opened.rumor;
        cache.wraps.set(wrap.id, rumor);
      } catch (e) {
        if (isSignerUnavailableError(e)) {
          return { rumors, error: SIGNER_UNAVAILABLE };
        }
        // Invalid, forged, undecryptable or non-DM wraps are rejected.
        continue;
      }
    }
    rumors.push({ wrapId: wrap.id, rumor });
  }
  return { rumors, error: null };
}

export async function openDmInbox({
  legacyEvents,
  giftWrapEvents,
  myPubkey,
  signer,
  cache,
}: OpenDmInboxInput): Promise<OpenDmInboxResult> {
  const myKey = myPubkey.toLowerCase();
  const collected: DmMessage[] = [];
  let legacyFailures = 0;

  for (const ev of legacyEvents) {
    const cached = cache.legacy.get(ev.id);
    if (cached) {
      collected.push(cached);
      continue;
    }
    const from = ev.pubkey.toLowerCase();
    const peer = from !== myKey
      ? from
      : ev.tags.find((t: string[]) =>
        t[0] === 'p' && typeof t[1] === 'string' && t[1].toLowerCase() !== myKey,
      )?.[1]?.toLowerCase();
    if (!peer) continue;
    if (!signer?.nip04?.decrypt) {
      return {
        messages: collected,
        reactions: [],
        readReceipts: [],
        legacyFailures,
        error: 'The signer is not available to decrypt messages. Retry when the wallet is connected.',
      };
    }
    try {
      const plaintext = await decryptLegacyDirectMessage(
        signer,
        from === myKey ? peer : from,
        ev.content,
      );
      const message: DmMessage = {
        id: ev.id,
        eventId: ev.id,
        from,
        peer,
        content: plaintext,
        created_at: ev.created_at,
        legacy: true,
        kind: 4,
        decrypted: true,
      };
      cache.legacy.set(ev.id, message);
      collected.push(message);
    } catch (e) {
      if (isSignerUnavailableError(e)) {
        return { messages: collected, reactions: [], readReceipts: [], legacyFailures, error: SIGNER_UNAVAILABLE };
      }
      legacyFailures += 1;
      collected.push({
        id: ev.id,
        eventId: ev.id,
        from,
        peer,
        content: '[Encrypted message — unable to decrypt]',
        created_at: ev.created_at,
        legacy: true,
        kind: 4,
        decrypted: false,
      });
    }
  }

  const opened = await openRumors(giftWrapEvents, signer, cache);
  if (opened.error) {
    return { messages: collected, reactions: [], readReceipts: [], legacyFailures, error: opened.error };
  }

  const messagesById = new Map<string, DmMessage>();
  const edits: Array<{ rumor: Rumor; from: string; peer: string; targetId: string }> = [];
  const deletionAuthors = new Map<string, Set<string>>();

  for (const { wrapId, rumor } of opened.rumors) {
    if (rumor.kind === 5) {
      for (const tag of rumor.tags) {
        if (tag[0] !== 'e' || typeof tag[1] !== 'string' || !tag[1]) continue;
        let authors = deletionAuthors.get(tag[1]);
        if (!authors) {
          authors = new Set();
          deletionAuthors.set(tag[1], authors);
        }
        authors.add(rumor.pubkey.toLowerCase());
      }
      continue;
    }
    if (rumor.kind !== 14 && rumor.kind !== 15) continue;

    const from = rumor.pubkey.toLowerCase();
    const pTags = rumor.tags
      .filter((t) => t[0] === 'p' && typeof t[1] === 'string')
      .map((t) => t[1].toLowerCase());
    const participants = new Set([from, ...pTags]);
    if (participants.size !== 2 || !participants.has(myKey)) continue;
    const peer = nip17ConversationPeer(rumor, myKey);
    if (!peer) continue;

    if (rumor.kind === 15) {
      const file = parseKind15FileRumor(rumor);
      if (!file) continue;
      const message: DmMessage = {
        id: rumor.id,
        eventId: wrapId,
        from,
        peer,
        content: rumor.content,
        created_at: rumor.created_at,
        legacy: false,
        kind: rumor.kind,
        decrypted: true,
        file,
        ...(tagValue(rumor.tags, 'e') ? { replyTo: tagValue(rumor.tags, 'e') } : {}),
      };
      const prior = messagesById.get(message.id);
      if (!prior || (!prior.decrypted && message.decrypted)) messagesById.set(message.id, message);
      continue;
    }

    // Kind 14 text message (or edit rumor)
    const editOf = tagValue(rumor.tags, 'edit');
    const hasSubject = rumor.tags.some((t) => t[0] === 'subject');
    const subjectRaw = tagValue(rumor.tags, 'subject');
    const replyTo = tagValue(rumor.tags, 'e');
    if (editOf) {
      edits.push({ rumor, from, peer, targetId: editOf });
      continue;
    }
    const message: DmMessage = {
      id: rumor.id,
      eventId: wrapId,
      from,
      peer,
      content: rumor.content,
      created_at: rumor.created_at,
      legacy: false,
      kind: rumor.kind,
      decrypted: true,
      ...(replyTo ? { replyTo } : {}),
      ...(hasSubject ? { subject: subjectRaw ?? '' } : {}),
    };
    const prior = messagesById.get(message.id);
    if (!prior || (!prior.decrypted && message.decrypted)) messagesById.set(message.id, message);
  }

  for (const legacy of collected) {
    const prior = messagesById.get(legacy.id);
    if (!prior || (!prior.decrypted && legacy.decrypted)) messagesById.set(legacy.id, legacy);
  }

  // Apply edits only when the editor authored the original message. Later
  // edits (by created_at, then id) win.
  edits.sort((a, b) => a.rumor.created_at - b.rumor.created_at || (a.rumor.id < b.rumor.id ? -1 : 1));
  for (const edit of edits) {
    const target = messagesById.get(edit.targetId);
    if (!target || target.legacy) continue;
    if (target.from !== edit.from) continue;
    if (edit.rumor.created_at < target.created_at) continue;
    target.content = edit.rumor.content;
    target.edited = true;
  }

  const messages = [...messagesById.values()]
    .filter((message) => !deletionAuthors.get(message.id)?.has(message.from))
    .sort((a, b) => a.created_at - b.created_at);

  const activeMessages = new Map(messages.map((m) => [m.id, m]));

  // Reactions: latest add/remove per (target, reactor, emoji) wins.
  interface ReactionState {
    id: string;
    eventId: string;
    from: string;
    peer: string;
    targetId: string;
    emoji: string;
    created_at: number;
    removed: boolean;
  }
  const reactionState = new Map<string, ReactionState>();
  const readReceiptsById = new Map<string, DmReadReceipt>();

  const reactionRumors = opened.rumors
    .filter(({ rumor }) => rumor.kind === NIP17_REACTION_KIND && typeof rumor.content === 'string')
    .sort((a, b) => a.rumor.created_at - b.rumor.created_at || (a.rumor.id < b.rumor.id ? -1 : 1));

  for (const { wrapId, rumor } of reactionRumors) {
    const reactor = rumor.pubkey.toLowerCase();

    if (rumor.content === NIP17_READ_RECEIPT_EMOJI) {
      // Read receipt: sent by the reader to the original sender (me).
      const eIds = rumor.tags
        .filter((t) => t[0] === 'e' && typeof t[1] === 'string' && HEX_ID_RE.test(t[1]))
        .map((t) => t[1].toLowerCase());
      if (eIds.length === 0) continue;
      const pTags = rumor.tags
        .filter((t) => t[0] === 'p' && typeof t[1] === 'string')
        .map((t) => t[1].toLowerCase());
      if (pTags.length > 0 && !pTags.includes(myKey)) continue;
      const matched: string[] = [];
      let peer: string | null = null;
      for (const id of eIds) {
        const target = activeMessages.get(id);
        if (!target) continue;
        if (target.from !== myKey) continue;
        if (reactor === myKey) continue;
        if (reactor !== target.peer) continue;
        if (!matched.includes(id)) matched.push(id);
        peer = target.peer;
      }
      if (!peer || matched.length === 0) continue;
      if (!readReceiptsById.has(rumor.id)) {
        readReceiptsById.set(rumor.id, {
          id: rumor.id,
          eventId: wrapId,
          from: reactor,
          peer,
          messageIds: matched,
          created_at: rumor.created_at,
        });
      }
      continue;
    }

    if (!rumor.content || rumor.content.length > 65) continue;
    const eTag = rumor.tags.find((t) => t[0] === 'e' && typeof t[1] === 'string');
    const targetId = eTag?.[1]?.toLowerCase();
    if (!targetId) continue;
    const target = activeMessages.get(targetId);
    if (!target) continue;
    // Only the two conversation participants may react to a 1:1 message.
    if (reactor !== myKey && reactor !== target.peer) continue;

    const isRemoval = rumor.content.startsWith('-');
    const emoji = isRemoval ? rumor.content.slice(1) : rumor.content;
    if (!emoji) continue;
    const key = `${targetId}:${reactor}:${emoji}`;
    const prev = reactionState.get(key);
    const next: ReactionState = {
      id: rumor.id,
      eventId: wrapId,
      from: reactor,
      peer: target.peer,
      targetId,
      emoji,
      created_at: rumor.created_at,
      removed: isRemoval,
    };
    if (!prev || rumor.created_at > prev.created_at || (rumor.created_at === prev.created_at && rumor.id > prev.id)) {
      reactionState.set(key, next);
    }
  }

  const reactions: DmReaction[] = [...reactionState.values()]
    .filter((r) => !r.removed)
    .map(({ removed: _removed, ...rest }) => rest)
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));

  const readReceipts = [...readReceiptsById.values()]
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));

  return {
    messages,
    reactions,
    readReceipts,
    legacyFailures,
    error: null,
  };
}
