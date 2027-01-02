// Count incoming NIP-17 direct messages for the unread badge.
// Only metadata is returned and cached in memory; plaintext and keys stay out.

import type { Event } from 'nostr-tools';
import { isSignerUnavailableError } from './directMessage';
import { nip17ConversationPeer, unwrapNip17Wrap, type Nip44Decryptor } from './nip17';
import { parseKind15FileRumor } from './nip17Media';

export interface IncomingNip17Meta {
  id: string;
  from: string;
  peer: string;
  at: number;
  kind: number;
}

export interface Nip17UnreadSigner {
  nip44?: {
    decrypt?: (senderPubkey: string, ciphertext: string) => Promise<string>;
  };
}

export async function collectIncomingNip17(
  wraps: Event[],
  myPubkey: string,
  signer: Nip17UnreadSigner | null | undefined,
  cache: Map<string, IncomingNip17Meta | null> = new Map(),
): Promise<IncomingNip17Meta[]> {
  if (!signer?.nip44?.decrypt) return [];
  const myKey = myPubkey.toLowerCase();
  const found = new Map<string, IncomingNip17Meta>();

  for (const wrap of wraps) {
    const cacheKey = `${myKey}:${wrap.id}`;
    let meta = cache.get(cacheKey);
    if (meta === undefined) {
      try {
        const { rumor } = await unwrapNip17Wrap(wrap, signer as unknown as Nip44Decryptor);
        if (rumor.kind !== 14 && rumor.kind !== 15) {
          cache.set(cacheKey, null);
          continue;
        }
        if (rumor.kind === 14 && rumor.tags.some((t) => t[0] === 'edit')) {
          // Edits update an existing message; they are not a new unread item.
          cache.set(cacheKey, null);
          continue;
        }
        if (rumor.kind === 15 && !parseKind15FileRumor(rumor)) {
          cache.set(cacheKey, null);
          continue;
        }
        const from = rumor.pubkey.toLowerCase();
        const pTags = rumor.tags
          .filter((t) => t[0] === 'p' && typeof t[1] === 'string')
          .map((t) => t[1].toLowerCase());
        const participants = new Set([from, ...pTags]);
        if (participants.size !== 2 || !participants.has(myKey)) {
          cache.set(cacheKey, null);
          continue;
        }
        const peer = nip17ConversationPeer(rumor, myKey);
        if (!peer || from === myKey) {
          // Own sent copies never count as unread.
          cache.set(cacheKey, null);
          continue;
        }
        meta = { id: rumor.id, from, peer, at: rumor.created_at, kind: rumor.kind };
        cache.set(cacheKey, meta);
      } catch (e) {
        if (!isSignerUnavailableError(e)) cache.set(cacheKey, null);
        continue;
      }
    }
    if (meta) found.set(meta.id, meta);
  }

  return [...found.values()];
}
