// ── NIP-59 gift wrap (minimal) over the app's signer abstraction ──────
//
// BCH Missions needs to exchange a participant's payout BCH address, order
// detail, and in-store proof PRIVATELY (see NIP.md § BCH Missions §16/§17).
// Those must never appear in a public event. NIP-59 gift wrapping is the
// agreed transport: a NIP-44-encrypted "rumor" (unsigned event) sealed by the
// sender and wrapped under a throwaway key so only the recipient can open it.
//
// Why not nostr-tools' nip59.wrapEvent directly? That helper requires the
// sender's RAW private key, which only exists for nsec logins — NIP-07
// extensions and NIP-46 bunkers never expose it. So we build the same
// construction on top of the universal `window.nostr` signer interface, which
// now exposes genuine NIP-44 v2 for every signer type (nsec, NIP-07, NIP-46).
//
// Construction (NIP-59):
//   rumor  — unsigned event (kind 14-style payload), carries the private data
//   seal   — kind 13, signed by the SENDER, content = nip44(sender→recipient, rumor)
//   wrap   — kind 1059, signed by an EPHEMERAL key, content = nip44(ephemeral→recipient, seal),
//            tagged ["p", recipient] so the recipient can find it
//
// SECURITY: private data lives only inside the encrypted rumor. We never log
// plaintext, payout addresses, or decrypted content.

import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  verifyEvent,
  nip44,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools';

/** Kind numbers from NIP-59. */
export const SEAL_KIND = 13;
export const GIFT_WRAP_KIND = 1059;

/** A rumor is an unsigned event (no `sig`) with a computed `id`. */
export type Rumor = Omit<UnsignedEvent, 'pubkey'> & { id: string; pubkey: string };

/**
 * The subset of `window.nostr` we rely on. Every signer the app installs
 * (nsec via createNsecSigner, NIP-07 extension, NIP-46 bunker) implements it,
 * and nip44 is now genuine NIP-44 v2 across all three.
 */
export interface Nip44Signer {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEvent & { id?: string }): Promise<Event>;
  nip44: {
    encrypt(recipientPubkey: string, plaintext: string): Promise<string>;
    decrypt(senderPubkey: string, ciphertext: string): Promise<string>;
  };
}

function getSigner(): Nip44Signer {
  const signer = (window as unknown as { nostr?: Nip44Signer }).nostr;
  if (!signer) throw new Error('No Nostr signer available');
  if (!signer.nip44?.encrypt || !signer.nip44?.decrypt) {
    // Explicit failure — never silently downgrade privacy.
    throw new Error('This signer does not support NIP-44 encryption required for private messages.');
  }
  return signer;
}

// Spread the created_at of wraps/seals over the past 2 days (NIP-59) to avoid
// leaking timing. The rumor keeps a real timestamp inside the encrypted body.
const TWO_DAYS = 2 * 24 * 60 * 60;
const nowSec = () => Math.floor(Date.now() / 1000);
const randomPastTimestamp = () => nowSec() - Math.floor(Math.random() * TWO_DAYS);

/**
 * Gift-wrap a private payload for `recipientPubkey`.
 *
 * `rumorContent` is the plaintext (JSON string) of the private message.
 * `rumorKind` defaults to 14 (NIP-17 direct-message rumor). Extra `tags` are
 * attached to the rumor (e.g. a Missions reference), NOT to the public wrap.
 *
 * Returns the signed kind-1059 wrap, ready to publish. The wrap reveals only:
 * the recipient (`p` tag), a randomised timestamp, and an ephemeral author —
 * never the sender, the content, or any address.
 */
export async function giftWrap(
  recipientPubkey: string,
  rumorContent: string,
  rumorKind = 14,
  tags: string[][] = [],
): Promise<Event> {
  const signer = getSigner();
  const senderPubkey = await signer.getPublicKey();

  // 1. Rumor — unsigned, carries the real payload + timestamp.
  const rumorBase: UnsignedEvent = {
    kind: rumorKind,
    created_at: nowSec(),
    tags,
    content: rumorContent,
    pubkey: senderPubkey,
  };
  const rumor: Rumor = { ...rumorBase, id: getEventHash(rumorBase) };

  // 2. Seal (kind 13) — signed by the SENDER, encrypts the rumor to the recipient.
  const sealContent = await signer.nip44.encrypt(recipientPubkey, JSON.stringify(rumor));
  const seal = await signer.signEvent({
    kind: SEAL_KIND,
    created_at: randomPastTimestamp(),
    tags: [],
    content: sealContent,
    pubkey: senderPubkey,
  });

  // 3. Wrap (kind 1059) — signed by an EPHEMERAL key, encrypts the seal to the
  //    recipient. The ephemeral key hides the sender from the public relay.
  const ephemeralKey = generateSecretKey();
  const wrapKey = nip44.v2.utils.getConversationKey(ephemeralKey, recipientPubkey);
  const wrapContent = nip44.v2.encrypt(JSON.stringify(seal), wrapKey);

  // finalizeEvent derives the pubkey from the ephemeral key and signs.
  return finalizeEvent(
    {
      kind: GIFT_WRAP_KIND,
      created_at: randomPastTimestamp(),
      tags: [['p', recipientPubkey]],
      content: wrapContent,
    },
    ephemeralKey,
  );
}

/**
 * Unwrap a kind-1059 gift wrap addressed to the current user.
 *
 * Verifies the construction end-to-end: the seal must be a validly-signed
 * kind-13 event, and the rumor it carries MUST claim the seal's author —
 * otherwise anyone could seal a rumor bearing someone else's pubkey. Returns
 * the decrypted rumor (whose `pubkey` is the authenticated sender). Throws on
 * any structural or signature failure.
 */
export async function unwrapGift(wrap: Event): Promise<Rumor> {
  if (wrap.kind !== GIFT_WRAP_KIND) {
    throw new Error(`unexpected wrap kind ${wrap.kind}, expected ${GIFT_WRAP_KIND}`);
  }
  const signer = getSigner();

  // Decrypt the wrap: the recipient is the current user, the "sender" of the
  // outer layer is the ephemeral wrap author (wrap.pubkey).
  const sealJson = await signer.nip44.decrypt(wrap.pubkey, wrap.content);
  const seal = JSON.parse(sealJson) as Event;
  if (seal.kind !== SEAL_KIND) {
    throw new Error(`unexpected seal kind ${seal.kind}, expected ${SEAL_KIND}`);
  }
  if (!verifyEvent(seal)) {
    throw new Error('seal signature is invalid');
  }

  // Decrypt the seal: authored by the real sender (seal.pubkey).
  const rumorJson = await signer.nip44.decrypt(seal.pubkey, seal.content);
  const rumor = JSON.parse(rumorJson) as Rumor;
  if (rumor.pubkey !== seal.pubkey) {
    throw new Error(`rumor pubkey ${rumor.pubkey} does not match seal pubkey ${seal.pubkey}`);
  }
  return rumor;
}
