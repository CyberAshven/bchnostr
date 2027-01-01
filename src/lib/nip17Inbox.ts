// Assemble the 1:1 direct-message inbox from legacy kind 4 events and NIP-17
// kind-1059 gift wraps. Legacy kind 4 messages are decrypted read-only and
// marked legacy; new messages are authenticated NIP-17 rumors.

import type { Event } from 'nostr-tools';
import { decryptLegacyDirectMessage, isSignerUnavailableError } from './directMessage';
import { nip17ConversationPeer, unwrapNip17Wrap, type Nip44Decryptor } from './nip17';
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
  legacyFailures: number;
  error: string | null;
}

const SIGNER_UNAVAILABLE = 'Decryption stopped because the signer is unavailable. Reconnect the wallet and retry.';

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
        return { messages: collected, legacyFailures, error: SIGNER_UNAVAILABLE };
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

  for (const wrap of giftWrapEvents) {
    let rumor = cache.wraps.get(wrap.id);
    if (!rumor) {
      if (!signer?.nip44?.decrypt) {
        return {
          messages: collected,
          legacyFailures,
          error: 'The signer does not support NIP-44 decryption required for private messages. Reconnect the wallet and retry.',
        };
      }
      try {
        const opened = await unwrapNip17Wrap(wrap, signer as unknown as Nip44Decryptor);
        rumor = opened.rumor;
        cache.wraps.set(wrap.id, rumor);
      } catch (e) {
        if (isSignerUnavailableError(e)) {
          return { messages: collected, legacyFailures, error: SIGNER_UNAVAILABLE };
        }
        // Invalid, forged, undecryptable or non-DM wraps are rejected.
        continue;
      }
    }
    if (rumor.kind === 5) continue;
    if (rumor.kind !== 14 && rumor.kind !== 15) continue;
    if (rumor.kind === 15 && !/^data:/i.test(rumor.content.trim())) continue;
    const from = rumor.pubkey.toLowerCase();
    const pTags = rumor.tags
      .filter((t) => t[0] === 'p' && typeof t[1] === 'string')
      .map((t) => t[1].toLowerCase());
    const participants = new Set([from, ...pTags]);
    if (participants.size !== 2 || !participants.has(myKey)) continue;
    const peer = nip17ConversationPeer(rumor, myKey);
    if (!peer) continue;
    collected.push({
      id: rumor.id,
      eventId: wrap.id,
      from,
      peer,
      content: rumor.content,
      created_at: rumor.created_at,
      legacy: false,
      kind: rumor.kind,
      decrypted: true,
    });
  }

  const deletions = new Map<string, Set<string>>();
  for (const wrap of giftWrapEvents) {
    const rumor = cache.wraps.get(wrap.id);
    if (!rumor || rumor.kind !== 5) continue;
    const target = rumor.tags.find((t) => t[0] === 'e' && t[1])?.[1];
    if (!target) continue;
    let authors = deletions.get(target);
    if (!authors) {
      authors = new Set();
      deletions.set(target, authors);
    }
    authors.add(rumor.pubkey.toLowerCase());
  }

  const deduped = new Map<string, DmMessage>();
  for (const message of collected) {
    const prior = deduped.get(message.id);
    if (!prior || (!prior.decrypted && message.decrypted)) deduped.set(message.id, message);
  }
  const messages = [...deduped.values()]
    .filter((message) => !deletions.get(message.id)?.has(message.from))
    .sort((a, b) => a.created_at - b.created_at);

  return { messages, legacyFailures, error: null };
}
