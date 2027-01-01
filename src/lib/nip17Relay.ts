// Relay side of NIP-17: kind 10050 DM relay lists and wrap publishing.
//
// Matches OPTN Wallet (src/platform/desktop/nostr/chat.ts) and Paytaca
// (src/wallet/nostr.ts, src/store/nostr-chat/actions.js):
//   - look up each recipient's kind 10050 and publish to those relays too
//   - always include the Paytaca discovery relay the other clients read from
//   - publish to the user's own read/write relays as well
// Relays stay subject to isRelayAllowed and must be TLS (wss://).

import { SimplePool, type Event, type UnsignedEvent } from 'nostr-tools';
import { getReadRelays, getRelays } from '../hooks/useNostrPublish';
import { isRelayAllowed } from './relayPolicy';
import { signRelayAuthTemplate } from './relayAuth';
import type { Nip44Signer, Rumor } from './giftwrap';
import {
  createDeletionRumor,
  createKind10050,
  createNip17GiftWraps,
  createUnsignedKind14,
  NIP17_DISCOVERY_RELAYS,
  NIP17_DM_RELAY_LIST_KIND,
  parseKind10050,
} from './nip17';

interface WindowSignerLike {
  getPublicKey?: () => Promise<string>;
  signEvent?: (event: UnsignedEvent & { id?: string }) => Promise<Event>;
  nip44?: {
    encrypt?: (recipientPubkey: string, plaintext: string) => Promise<string>;
    decrypt?: (senderPubkey: string, ciphertext: string) => Promise<string>;
  };
}

/** The active window.nostr signer when it has every NIP-44 method we need. */
export function getActiveNip44Signer(): Nip44Signer | null {
  const signer = (window as unknown as { nostr?: WindowSignerLike }).nostr;
  if (
    !signer?.getPublicKey
    || !signer.signEvent
    || !signer.nip44?.encrypt
    || !signer.nip44?.decrypt
  ) {
    return null;
  }
  return signer as Nip44Signer;
}

let pool: SimplePool | null = null;

function getPool(): SimplePool {
  if (!pool) {
    pool = new SimplePool();
    pool.automaticallyAuth = () => signRelayAuthTemplate;
  }
  return pool;
}

function queryAuthParams(maxWait: number): Parameters<SimplePool['get']>[2] {
  return { maxWait, onauth: signRelayAuthTemplate } as unknown as Parameters<SimplePool['get']>[2];
}

export function allowedDmRelays(relays: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of relays) {
    if (typeof url !== 'string' || !url.startsWith('wss://') || !isRelayAllowed(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export function dmLookupRelays(extra: string[] = []): string[] {
  return allowedDmRelays([
    ...getReadRelays(),
    ...getRelays(),
    ...NIP17_DISCOVERY_RELAYS,
    ...extra,
  ]);
}

const DM_RELAY_CACHE_TTL_MS = 10 * 60 * 1000;
const dmRelayCache = new Map<string, { ts: number; relays: string[] }>();

export function clearDmRelayCache(): void {
  dmRelayCache.clear();
}

/** Fetch a pubkey's kind 10050 DM relays (cached for 10 minutes). */
export async function fetchDmRelays(pubkey: string): Promise<string[]> {
  const key = pubkey.toLowerCase();
  const hit = dmRelayCache.get(key);
  if (hit && Date.now() - hit.ts < DM_RELAY_CACHE_TTL_MS) return hit.relays;

  const lookup = dmLookupRelays();
  let relays: string[] = [];
  if (lookup.length > 0) {
    try {
      const evt = await getPool().get(
        lookup,
        { kinds: [NIP17_DM_RELAY_LIST_KIND], authors: [key] },
        queryAuthParams(4000),
      );
      if (evt) {
        try {
          relays = allowedDmRelays(parseKind10050(evt));
        } catch {
          /* invalid or forged relay list: ignore */
        }
      }
    } catch {
      /* unreachable relays: treat as no list */
    }
  }
  dmRelayCache.set(key, { ts: Date.now(), relays });
  return relays;
}

function isDeliveryResult(result: PromiseSettledResult<string>): boolean {
  if (result.status !== 'fulfilled') return false;
  const reason = typeof result.value === 'string' ? result.value : '';
  return !reason.startsWith('connection failure') && !reason.startsWith('connection skipped');
}

/** Publish already-signed wraps to own relays, discovery and recipient relays. */
export async function publishNip17Events(
  events: Event[],
  extraRelays: string[] = [],
): Promise<{ accepted: number; relays: string[] }> {
  if (events.length === 0) return { accepted: 0, relays: [] };
  const targets = dmLookupRelays(extraRelays);
  if (targets.length === 0) throw new Error('No allowed relays for private messages');
  const settled = await Promise.allSettled(
    events.flatMap((event) => getPool().publish(targets, event, { onauth: signRelayAuthTemplate })),
  );
  const accepted = settled.filter(isDeliveryResult).length;
  if (accepted === 0) throw new Error('No relay accepted the private message');
  return { accepted, relays: targets };
}

async function dmRelaysForRecipients(recipients: string[], selfPubkey: string): Promise<string[]> {
  const others = [...new Set(
    recipients.map((p) => p.toLowerCase()).filter((p) => p !== selfPubkey),
  )];
  const lists = await Promise.all(others.map((pubkey) => fetchDmRelays(pubkey)));
  return allowedDmRelays(lists.flat());
}

/** Publish this user's kind 10050 DM relay list. */
export async function publishOwnDmRelayList(
  signer: Nip44Signer,
): Promise<{ event: Event; relays: string[]; accepted: number }> {
  const relays = dmLookupRelays();
  if (relays.length === 0) throw new Error('No allowed relays for the DM relay list');
  const event = await createKind10050(relays, signer);
  const settled = await Promise.allSettled(
    getPool().publish(relays, event, { onauth: signRelayAuthTemplate }),
  );
  const accepted = settled.filter(isDeliveryResult).length;
  return { event, relays, accepted };
}

/** Gift-wrap and publish an arbitrary rumor (kind 14 message, kind 5 delete). */
export async function publishNip17Rumor(
  rumor: Rumor,
  signer: Nip44Signer,
  recipientPubKeys: string[],
): Promise<{ wraps: Event[]; accepted: number }> {
  const selfPubkey = (await signer.getPublicKey()).toLowerCase();
  if (rumor.pubkey.toLowerCase() !== selfPubkey) {
    throw new Error('Rumor pubkey does not match the active signer');
  }
  const wraps = await createNip17GiftWraps(rumor, signer, recipientPubKeys);
  const extraRelays = await dmRelaysForRecipients(recipientPubKeys, selfPubkey);
  const { accepted } = await publishNip17Events(wraps, extraRelays);
  return { wraps, accepted };
}

/** Build and send a NIP-17 1:1 text DM. Never falls back to kind 4. */
export async function sendNip17DirectMessage(
  signer: Nip44Signer,
  peerPubKey: string,
  text: string,
): Promise<{ rumor: Rumor; wraps: Event[] }> {
  const selfPubkey = (await signer.getPublicKey()).toLowerCase();
  const peer = peerPubKey.trim().toLowerCase();
  if (selfPubkey === peer) throw new Error("You can't message yourself");
  const rumor = createUnsignedKind14({
    content: text,
    senderPubKey: selfPubkey,
    members: [selfPubkey, peer],
  });
  const { wraps } = await publishNip17Rumor(rumor, signer, [peer]);
  return { rumor, wraps };
}

/** Gift-wrap a kind-5 deletion for this 1:1 conversation. */
export async function sendNip17Deletion(
  signer: Nip44Signer,
  peerPubKey: string,
  messageId: string,
): Promise<{ rumor: Rumor; wraps: Event[] }> {
  const selfPubkey = (await signer.getPublicKey()).toLowerCase();
  const peer = peerPubKey.trim().toLowerCase();
  const rumor = createDeletionRumor(selfPubkey, messageId);
  const { wraps } = await publishNip17Rumor(rumor, signer, [peer]);
  return { rumor, wraps };
}
