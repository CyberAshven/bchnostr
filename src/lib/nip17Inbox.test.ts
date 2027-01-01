import { describe, it, expect } from 'vitest';
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  nip44,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import { createNsecSigner } from './nsecSigner';
import {
  createDeletionRumor,
  createNip17GiftWraps,
  createUnsignedKind14,
} from './nip17';
import { openDmInbox, type DmInboxCache, type DmInboxSigner } from './nip17Inbox';
import { nip17InteropFixture as fixture } from './nip17Interop.fixture';
import type { Rumor } from './giftwrap';

const aliceSk = hexToBytes('11'.repeat(32));
const bobSk = hexToBytes('22'.repeat(32));
const carolSk = hexToBytes('33'.repeat(32));
const alicePk = getPublicKey(aliceSk);
const bobPk = getPublicKey(bobSk);
const carolPk = getPublicKey(carolSk);
const alice = createNsecSigner(aliceSk);
const bob = createNsecSigner(bobSk);
const carol = createNsecSigner(carolSk);

function emptyCache(): DmInboxCache {
  return { legacy: new Map(), wraps: new Map() };
}

async function legacyKind4(
  senderSk: Uint8Array,
  senderSigner: ReturnType<typeof createNsecSigner>,
  recipientPk: string,
  plaintext: string,
  createdAt = 1700000000,
): Promise<Event> {
  const content = await senderSigner.nip04.encrypt(recipientPk, plaintext);
  return finalizeEvent(
    { kind: 4, created_at: createdAt, tags: [['p', recipientPk]], content },
    senderSk,
  );
}

describe('openDmInbox', () => {
  it('reads old kind 4 messages and marks them legacy', async () => {
    const incoming = await legacyKind4(aliceSk, alice, bobPk, 'old incoming');
    const outgoing = await legacyKind4(bobSk, bob, alicePk, 'old outgoing', 1700000001);
    const result = await openDmInbox({
      legacyEvents: [incoming, outgoing],
      giftWrapEvents: [],
      myPubkey: bobPk,
      signer: bob,
      cache: emptyCache(),
    });
    expect(result.error).toBeNull();
    expect(result.legacyFailures).toBe(0);
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toMatchObject({
      id: incoming.id,
      from: alicePk,
      peer: alicePk,
      content: 'old incoming',
      legacy: true,
      kind: 4,
      decrypted: true,
    });
    expect(result.messages[1]).toMatchObject({
      id: outgoing.id,
      from: bobPk,
      peer: alicePk,
      content: 'old outgoing',
      legacy: true,
      kind: 4,
      decrypted: true,
    });
  });

  it('marks undecryptable old kind 4 messages as failed and counts them', async () => {
    const bad = finalizeEvent(
      { kind: 4, created_at: 1700000000, tags: [['p', bobPk]], content: 'not-valid-nip04?iv=x' },
      aliceSk,
    );
    const result = await openDmInbox({
      legacyEvents: [bad],
      giftWrapEvents: [],
      myPubkey: bobPk,
      signer: bob,
      cache: emptyCache(),
    });
    expect(result.legacyFailures).toBe(1);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({ legacy: true, decrypted: false });
  });

  it('returns an explicit error when no NIP-44 signer can open wraps', async () => {
    const rumor = createUnsignedKind14({ content: 'hi', senderPubKey: alicePk, members: [alicePk, bobPk] });
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk]);
    const signer: DmInboxSigner = {
      nip04: { decrypt: bob.nip04.decrypt },
    };
    const result = await openDmInbox({
      legacyEvents: [],
      giftWrapEvents: wraps,
      myPubkey: bobPk,
      signer,
      cache: emptyCache(),
    });
    expect(result.messages).toEqual([]);
    expect(result.error).toMatch(/NIP-44 decryption required/);
  });

  it('returns an explicit error when no NIP-04 signer can read old messages', async () => {
    const incoming = await legacyKind4(aliceSk, alice, bobPk, 'old');
    const result = await openDmInbox({
      legacyEvents: [incoming],
      giftWrapEvents: [],
      myPubkey: bobPk,
      signer: { nip44: bob.nip44 },
      cache: emptyCache(),
    });
    expect(result.messages).toEqual([]);
    expect(result.error).toMatch(/signer is not available to decrypt/);
  });

  it('stops and reports when the signer times out', async () => {
    const incoming = await legacyKind4(aliceSk, alice, bobPk, 'old');
    const signer: DmInboxSigner = {
      nip04: { decrypt: async () => { throw Object.assign(new Error('timeout'), { code: 'timeout' }); } },
    };
    const result = await openDmInbox({
      legacyEvents: [incoming],
      giftWrapEvents: [],
      myPubkey: bobPk,
      signer,
      cache: emptyCache(),
    });
    expect(result.messages).toEqual([]);
    expect(result.error).toMatch(/signer is unavailable/);
  });

  it('opens NIP-17 wraps once per rumor and ignores the sender self copy', async () => {
    const rumor = createUnsignedKind14({
      content: 'new message',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk]);
    expect(wraps).toHaveLength(2);
    const result = await openDmInbox({
      legacyEvents: [],
      giftWrapEvents: [...wraps, ...wraps],
      myPubkey: bobPk,
      signer: bob,
      cache: emptyCache(),
    });
    expect(result.error).toBeNull();
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      id: rumor.id,
      from: alicePk,
      peer: alicePk,
      content: 'new message',
      legacy: false,
      kind: 14,
      decrypted: true,
    });
  });

  it('deduplicates Paytaca peer copy and self-signed archive wrap', async () => {
    const result = await openDmInbox({
      legacyEvents: [],
      giftWrapEvents: [
        fixture.paytaca.wrap_for_alice as unknown as Event,
        fixture.paytaca.archive_wrap as unknown as Event,
      ],
      myPubkey: alicePk,
      signer: alice,
      cache: emptyCache(),
    });
    expect(result.error).toBeNull();
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      from: alicePk,
      peer: bobPk,
      content: fixture.content,
      legacy: false,
      kind: 14,
    });
  });

  it('rejects a forged wrap whose inner sender is not the seal signer', async () => {
    const validRumor = createUnsignedKind14({
      content: 'real message',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const validWraps = await createNip17GiftWraps(validRumor, alice, [bobPk]);

    const forgedRumor = createUnsignedKind14({
      content: 'forged',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const seal = finalizeEvent(
      {
        kind: 13,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: nip44.v2.encrypt(
          JSON.stringify(forgedRumor),
          nip44.v2.utils.getConversationKey(carolSk, bobPk),
        ),
      },
      carolSk,
    );
    const ephemeral = generateSecretKey();
    const forgedWrap = finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', bobPk]],
        content: nip44.v2.encrypt(
          JSON.stringify(seal),
          nip44.v2.utils.getConversationKey(ephemeral, bobPk),
        ),
      },
      ephemeral,
    );

    const result = await openDmInbox({
      legacyEvents: [],
      giftWrapEvents: [...validWraps, forgedWrap],
      myPubkey: bobPk,
      signer: bob,
      cache: emptyCache(),
    });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('real message');
  });

  it('ignores multi-member kind 14 rooms and non-data kind 15 files', async () => {
    const groupRumor = createUnsignedKind14({
      content: 'group copy',
      senderPubKey: alicePk,
      members: [alicePk, bobPk, carolPk],
    });
    const groupWraps = await createNip17GiftWraps(groupRumor, alice, [bobPk]);

    const fileBase: UnsignedEvent = {
      kind: 15,
      pubkey: alicePk,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['file-type', 'image/png'], ['p', bobPk]],
      content: 'https://cdn.example/photo.png',
    };
    const linkFile: Rumor = { ...fileBase, id: getEventHash(fileBase) };
    const fileWraps = await createNip17GiftWraps(linkFile, alice, [bobPk]);

    const result = await openDmInbox({
      legacyEvents: [],
      giftWrapEvents: [...groupWraps, ...fileWraps],
      myPubkey: bobPk,
      signer: bob,
      cache: emptyCache(),
    });
    expect(result.messages).toEqual([]);
  });

  it('accepts inline data kind 15 file rumors', async () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const fileBase: UnsignedEvent = {
      kind: 15,
      pubkey: alicePk,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['file-type', 'image/png'], ['p', bobPk]],
      content: dataUrl,
    };
    const fileRumor: Rumor = { ...fileBase, id: getEventHash(fileBase) };
    const wraps = await createNip17GiftWraps(fileRumor, alice, [bobPk]);
    const result = await openDmInbox({
      legacyEvents: [],
      giftWrapEvents: wraps,
      myPubkey: bobPk,
      signer: bob,
      cache: emptyCache(),
    });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({ kind: 15, content: dataUrl, legacy: false });
  });

  it('applies wrapped kind 5 deletions only from the message author', async () => {
    const aliceRumor = createUnsignedKind14({
      content: 'from alice',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      createdAt: 1700000100,
    });
    const carolRumor = createUnsignedKind14({
      content: 'from carol',
      senderPubKey: carolPk,
      members: [carolPk, bobPk],
      createdAt: 1700000200,
    });
    const aliceWraps = await createNip17GiftWraps(aliceRumor, alice, [bobPk]);
    const carolWraps = await createNip17GiftWraps(carolRumor, carol, [bobPk]);
    const forgedDeletion = createDeletionRumor(carolPk, aliceRumor.id);
    const forgedDeletionWraps = await createNip17GiftWraps(forgedDeletion, carol, [bobPk]);

    const stillThere = await openDmInbox({
      legacyEvents: [],
      giftWrapEvents: [...aliceWraps, ...carolWraps, ...forgedDeletionWraps],
      myPubkey: bobPk,
      signer: bob,
      cache: emptyCache(),
    });
    expect(stillThere.messages.map((m) => m.content)).toEqual(['from alice', 'from carol']);

    const realDeletion = createDeletionRumor(alicePk, aliceRumor.id);
    const realDeletionWraps = await createNip17GiftWraps(realDeletion, alice, [bobPk]);
    const afterDelete = await openDmInbox({
      legacyEvents: [],
      giftWrapEvents: [...aliceWraps, ...carolWraps, ...realDeletionWraps],
      myPubkey: bobPk,
      signer: bob,
      cache: emptyCache(),
    });
    expect(afterDelete.messages.map((m) => m.content)).toEqual(['from carol']);
  });
});
