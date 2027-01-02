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
  unwrapNip17Wrap,
} from './nip17';
import { collectIncomingNip17, type IncomingNip17Meta } from './nip17Unread';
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

function manualRumor(partial: Omit<UnsignedEvent, 'pubkey'> & { pubkey: string }): Rumor {
  return { ...partial, id: getEventHash(partial) };
}

describe('collectIncomingNip17', () => {
  it('counts an incoming NIP-17 message once across repeated wraps and self copies', async () => {
    const at = 1700000100;
    const rumor = createUnsignedKind14({
      content: 'unread hello',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      createdAt: at,
    });
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk]);
    const list = await collectIncomingNip17([...wraps, ...wraps], bobPk, bob);
    expect(list).toEqual([{
      id: rumor.id,
      from: alicePk,
      peer: alicePk,
      at,
      kind: 14,
    }]);
  });

  it('ignores the sender own self copy', async () => {
    const rumor = createUnsignedKind14({
      content: 'mine',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk]);
    const list = await collectIncomingNip17(wraps, alicePk, alice);
    expect(list).toEqual([]);
  });

  it('reads the Paytaca peer wrap and ignores its archive copy for the sender', async () => {
    const forBob = await collectIncomingNip17(
      [fixture.paytaca.wrap_for_bob as unknown as Event],
      bobPk,
      bob,
    );
    expect(forBob).toHaveLength(1);
    expect(forBob[0]).toMatchObject({ from: alicePk, kind: 14 });

    const forAlice = await collectIncomingNip17(
      [
        fixture.paytaca.wrap_for_alice as unknown as Event,
        fixture.paytaca.archive_wrap as unknown as Event,
      ],
      alicePk,
      alice,
    );
    expect(forAlice).toEqual([]);
  });

  it('counts inline kind 15 files and skips old kinds, MLS welcomes and group copies', async () => {
    const at = 1700000200;
    const file = manualRumor({
      kind: 15,
      pubkey: alicePk,
      created_at: at,
      tags: [['file-type', 'image/png'], ['p', bobPk]],
      content: 'data:image/png;base64,iVBORw0KGgo=',
    });
    const fileWraps = await createNip17GiftWraps(file, alice, [bobPk]);

    const linkFile = manualRumor({
      kind: 15,
      pubkey: alicePk,
      created_at: at,
      tags: [['file-type', 'image/png'], ['p', bobPk]],
      content: 'https://cdn.example/photo.png',
    });
    const linkWraps = await createNip17GiftWraps(linkFile, alice, [bobPk]);

    const group = createUnsignedKind14({
      content: 'group',
      senderPubKey: alicePk,
      members: [alicePk, bobPk, carolPk],
    });
    const groupWraps = await createNip17GiftWraps(group, alice, [bobPk]);

    const deletion = createDeletionRumor(alicePk, file.id);
    const deletionWraps = await createNip17GiftWraps(deletion, alice, [bobPk]);

    const welcome = manualRumor({
      kind: 444,
      pubkey: alicePk,
      created_at: at,
      tags: [['relays', 'wss://relay.example']],
      content: 'ab'.repeat(16),
    });
    const welcomeWraps = await createNip17GiftWraps(welcome, alice, [bobPk]);

    const list = await collectIncomingNip17(
      [...fileWraps, ...linkWraps, ...groupWraps, ...deletionWraps, ...welcomeWraps],
      bobPk,
      bob,
    );
    expect(list).toEqual([{
      id: file.id,
      from: alicePk,
      peer: alicePk,
      at,
      kind: 15,
    }]);
  });


  it('counts Paytaca encrypted kind 15 files but not edit rumors', async () => {
    const at = 1700000300;
    const original = createUnsignedKind14({
      content: 'hello',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      createdAt: at,
    });
    const edit = createUnsignedKind14({
      content: 'hello edited',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      editOf: original.id,
      createdAt: at + 1,
    });
    const packed = new Uint8Array(44);
    packed.fill(3, 0, 32);
    packed.fill(4, 32, 44);
    const d = btoa(String.fromCharCode(...packed));
    const file = manualRumor({
      kind: 15,
      pubkey: alicePk,
      created_at: at + 2,
      tags: [['p', bobPk], ['d', d], ['m', 'image/png']],
      content: 'a'.repeat(64),
    });
    const list = await collectIncomingNip17(
      [
        ...(await createNip17GiftWraps(original, alice, [bobPk])),
        ...(await createNip17GiftWraps(edit, alice, [bobPk])),
        ...(await createNip17GiftWraps(file, alice, [bobPk])),
      ],
      bobPk,
      bob,
    );
    expect(list.map((m) => m.id).sort()).toEqual([original.id, file.id].sort());
  });

  it('ignores a wrap whose inner sender is not the seal signer', async () => {
    const forged = createUnsignedKind14({
      content: 'forged',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const seal = finalizeEvent(
      {
        kind: 13,
        created_at: 1,
        tags: [],
        content: nip44.v2.encrypt(
          JSON.stringify(forged),
          nip44.v2.utils.getConversationKey(carolSk, bobPk),
        ),
      },
      carolSk,
    );
    const ephemeral = generateSecretKey();
    const wrap = finalizeEvent(
      {
        kind: 1059,
        created_at: 1,
        tags: [['p', bobPk]],
        content: nip44.v2.encrypt(
          JSON.stringify(seal),
          nip44.v2.utils.getConversationKey(ephemeral, bobPk),
        ),
      },
      ephemeral,
    );
    const list = await collectIncomingNip17([wrap], bobPk, bob);
    expect(list).toEqual([]);
  });

  it('returns empty when the signer cannot decrypt and caches successful metadata', async () => {
    const rumor = createUnsignedKind14({
      content: 'cached',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk]);
    expect(await collectIncomingNip17(wraps, bobPk, null)).toEqual([]);
    expect(await collectIncomingNip17(wraps, bobPk, {})).toEqual([]);

    let decrypts = 0;
    const counting = {
      nip44: {
        decrypt: async (peer: string, ciphertext: string) => {
          decrypts += 1;
          return bob.nip44.decrypt(peer, ciphertext);
        },
      },
    };
    const cache = new Map<string, IncomingNip17Meta | null>();
    const first = await collectIncomingNip17(wraps, bobPk, counting, cache);
    const firstDecrypts = decrypts;
    const second = await collectIncomingNip17(wraps, bobPk, counting, cache);
    expect(second).toEqual(first);
    expect(first).toHaveLength(1);
    expect(decrypts).toBe(firstDecrypts);
  });

  it('does not count messages to a different recipient', async () => {
    const rumor = createUnsignedKind14({
      content: 'for carol',
      senderPubKey: alicePk,
      members: [alicePk, carolPk],
    });
    const wraps = await createNip17GiftWraps(rumor, alice, [carolPk]);
    for (const wrap of wraps) {
      await expect(unwrapNip17Wrap(wrap, bob)).rejects.toThrow();
    }
    expect(await collectIncomingNip17(wraps, bobPk, bob)).toEqual([]);
  });
});
