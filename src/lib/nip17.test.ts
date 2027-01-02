import { describe, it, expect } from 'vitest';
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  nip17,
  nip44,
  nip59,
  verifyEvent,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import { createNsecSigner } from './nsecSigner';
import type { Nip44Signer, Rumor } from './giftwrap';
import {
  buildKind10050Template,
  createDeletionRumor,
  createKind10050,
  createNip17GiftWraps,
  createReactionRumor,
  createReadReceiptRumor,
  createUnsignedKind14,
  nip17ConversationPeer,
  NIP17_ENCRYPTION_KEY_KIND,
  NIP17_READ_RECEIPT_EMOJI,
  NIP17_REACTION_KIND,
  NIP17_DM_RELAY_LIST_KIND,
  parseKind10044EncryptionKey,
  parseKind10050,
  parseSealEncryptionPubkey,
  unwrapNip17Wrap,
} from './nip17';
import { nip17InteropFixture as fixture } from './nip17Interop.fixture';

const aliceSk = hexToBytes(fixture.alice_secret_hex);
const bobSk = hexToBytes(fixture.bob_secret_hex);
const alicePk = fixture.alice_pubkey_hex;
const bobPk = fixture.bob_pubkey_hex;
const alice = createNsecSigner(aliceSk);
const bob = createNsecSigner(bobSk);

/** OPTN's chat.ts imports unwrapEvent from nostr-tools/nip17. */
function openWithOptnCode(wrap: Event, secret: Uint8Array) {
  return nip17.unwrapEvent(wrap, secret);
}

/** Paytaca's unwrapGiftWrap from src/wallet/nostr.ts (nostr-tools nip59 + seal pubkey check). */
function openWithPaytacaCode(wrap: Event, receiverSecretHex: string) {
  const secret = hexToBytes(receiverSecretHex);
  const rumor = nip59.unwrapEvent(wrap, secret);
  const conversationKey = nip44.getConversationKey(secret, wrap.pubkey);
  const seal = JSON.parse(nip44.decrypt(wrap.content, conversationKey)) as Event;
  if (seal.pubkey !== rumor.pubkey) throw new Error('Seal pubkey does not match rumor pubkey');
  return { rumor, sealPubkey: rumor.pubkey };
}

describe('NIP-17 interop with OPTN Wallet and Paytaca', () => {
  it('opens the OPTN Wallet fixture wrap and self copy', async () => {
    const forBob = await unwrapNip17Wrap(fixture.optn.wrap_for_bob as unknown as Event, bob);
    expect(forBob.sealPubkey).toBe(alicePk);
    expect(forBob.rumor.kind).toBe(14);
    expect(forBob.rumor.pubkey).toBe(alicePk);
    expect(forBob.rumor.content).toBe(fixture.content);
    expect(forBob.rumor.tags).toEqual([
      ['p', bobPk],
      ['subject', fixture.subject],
    ]);
    expect(forBob.rumor.id).toBe(getEventHash(forBob.rumor as UnsignedEvent));

    const forAlice = await unwrapNip17Wrap(fixture.optn.wrap_for_alice as unknown as Event, alice);
    expect(forAlice.rumor.id).toBe(forBob.rumor.id);
  });

  it('opens the Paytaca peer wrap and self-signed archive wrap', async () => {
    const forBob = await unwrapNip17Wrap(fixture.paytaca.wrap_for_bob as unknown as Event, bob);
    expect(forBob.sealPubkey).toBe(alicePk);
    expect(forBob.rumor.kind).toBe(14);
    expect(forBob.rumor.pubkey).toBe(alicePk);
    expect(forBob.rumor.content).toBe(fixture.content);
    expect(forBob.rumor.tags).toEqual([
      ['p', bobPk],
      ['subject', fixture.subject],
    ]);

    const archive = await unwrapNip17Wrap(fixture.paytaca.archive_wrap as unknown as Event, alice);
    expect(archive.sealPubkey).toBe(alicePk);
    expect(archive.rumor.content).toBe(fixture.content);
    expect(archive.rumor.id).toBe(forBob.rumor.id);
    expect(fixture.paytaca.archive_wrap.pubkey).toBe(alicePk);
  });

  it('creates the same kind 14 rumor fields and tags as Paytaca and OPTN', () => {
    const ours = createUnsignedKind14({
      content: fixture.content,
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      subject: fixture.subject,
      createdAt: fixture.paytaca.rumor.created_at,
    });
    // Paytaca's createUnsignedKind14 sets id with getEventHash too.
    expect(ours).toEqual(fixture.paytaca.rumor);
    expect(ours).toEqual({ ...fixture.optn.rumor, id: ours.id });
  });

  it('wraps a message that opens with OPTN code in both directions', async () => {
    const rumor = createUnsignedKind14({
      content: fixture.content,
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      subject: fixture.subject,
    });
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk]);
    expect(wraps).toHaveLength(2);

    const forBob = wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bobPk));
    const forAlice = wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === alicePk));
    expect(forBob).toBeDefined();
    expect(forAlice).toBeDefined();

    // Public wraps hide the plaintext and the real sender.
    expect(JSON.stringify(wraps)).not.toContain(fixture.content);
    expect(JSON.stringify(forBob)).not.toContain(alicePk);
    expect(forBob!.kind).toBe(1059);
    expect(forBob!.pubkey).not.toBe(alicePk);

    const optnSeen = openWithOptnCode(forBob!, bobSk);
    expect(optnSeen.kind).toBe(14);
    expect(optnSeen.pubkey).toBe(alicePk);
    expect(optnSeen.content).toBe(fixture.content);
    expect(optnSeen.tags).toEqual([
      ['p', bobPk],
      ['subject', fixture.subject],
    ]);
    expect(optnSeen.id).toBe(rumor.id);

    const optnSeenSelf = openWithOptnCode(forAlice!, aliceSk);
    expect(optnSeenSelf.id).toBe(rumor.id);
  });

  it('wraps a message that opens with Paytaca code in both directions', async () => {
    const rumor = createUnsignedKind14({
      content: fixture.content,
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      subject: fixture.subject,
    });
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk]);
    const forBob = wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bobPk))!;
    const forAlice = wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === alicePk))!;

    const paytacaSeen = openWithPaytacaCode(forBob, fixture.bob_secret_hex);
    expect(paytacaSeen.sealPubkey).toBe(alicePk);
    expect(paytacaSeen.rumor.kind).toBe(14);
    expect(paytacaSeen.rumor.content).toBe(fixture.content);
    expect(paytacaSeen.rumor.tags).toEqual([
      ['p', bobPk],
      ['subject', fixture.subject],
    ]);
    expect(paytacaSeen.rumor.id).toBe(rumor.id);

    const paytacaSeenSelf = openWithPaytacaCode(forAlice, fixture.alice_secret_hex);
    expect(paytacaSeenSelf.rumor.id).toBe(rumor.id);

    // Our verifying unwrap also opens both and authenticates the sender.
    const ours = await unwrapNip17Wrap(forBob, bob);
    expect(ours.rumor).toEqual(rumor);
    expect(ours.sealPubkey).toBe(alicePk);
    const oursSelf = await unwrapNip17Wrap(forAlice, alice);
    expect(oursSelf.rumor).toEqual(rumor);
  });

  it('kind 10050 relay list matches OPTN and Paytaca events', async () => {
    const relays = ['wss://relay.paytaca.com', 'wss://nos.lol'];
    const ours = await createKind10050(relays, alice);
    expect(ours.kind).toBe(NIP17_DM_RELAY_LIST_KIND);
    expect(ours.content).toBe('');
    expect(ours.pubkey).toBe(alicePk);
    expect(ours.tags).toEqual([
      ['relay', 'wss://relay.paytaca.com'],
      ['relay', 'wss://nos.lol'],
    ]);
    expect(buildKind10050Template(relays, 123).tags).toEqual(ours.tags);

    expect(ours.tags).toEqual(fixture.optn.kind10050.tags);
    expect(ours.tags).toEqual(fixture.paytaca.kind10050.tags);
    expect(parseKind10050(fixture.optn.kind10050 as unknown as Event)).toEqual(relays);
    expect(parseKind10050(fixture.paytaca.kind10050 as unknown as Event)).toEqual(relays);
    expect(parseKind10050(ours)).toEqual(relays);
  });
});

describe('NIP-17 DM sending and validation', () => {
  it('creates a peer wrap and a self copy with the Paytaca self tag', async () => {
    const rumor = createUnsignedKind14({
      content: 'gm',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      replyTo: 'a'.repeat(64),
      editOf: 'b'.repeat(64),
    });
    expect(rumor.tags).toEqual([
      ['p', bobPk],
      ['e', 'a'.repeat(64)],
      ['edit', 'b'.repeat(64)],
    ]);
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk]);
    expect(wraps).toHaveLength(2);
    expect(wraps[0].tags).toEqual([['p', alicePk], ['self']]);
    expect(wraps[1].tags).toEqual([['p', bobPk]]);
    for (const wrap of wraps) {
      expect(wrap.kind).toBe(1059);
      expect(verifyWrap(wrap)).toBe(true);
    }

    // Passing the sender again must not create duplicate wraps.
    const duplicates = await createNip17GiftWraps(rumor, alice, [bobPk, alicePk]);
    expect(duplicates).toHaveLength(2);
  });

  it('rejects a gift wrap whose inner sender is not the signer of the seal', async () => {
    const attackerSk = hexToBytes('33'.repeat(32));
    const attackerPk = getPublicKey(attackerSk);
    expect(attackerPk).not.toBe(alicePk);

    // Rumor claims Alice as sender, but Carol signs the seal.
    const forgedRumor = createUnsignedKind14({
      content: 'forged sender',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const sealContent = nip44.v2.encrypt(
      JSON.stringify(forgedRumor),
      nip44.v2.utils.getConversationKey(attackerSk, bobPk),
    );
    const seal = finalizeEvent(
      { kind: 13, created_at: Math.floor(Date.now() / 1000), tags: [], content: sealContent },
      attackerSk,
    );
    const ephemeral = generateSecretKey();
    const wrap = finalizeEvent(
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

    await expect(unwrapNip17Wrap(wrap, bob)).rejects.toThrow(/does not match seal pubkey/i);
  });

  it('rejects a seal with an invalid signature', async () => {
    const rumor = createUnsignedKind14({ content: 'bad sig', senderPubKey: alicePk, members: [alicePk, bobPk] });
    const sealContent = await alice.nip44.encrypt(bobPk, JSON.stringify(rumor));
    const seal = finalizeEvent(
      { kind: 13, created_at: 1, tags: [], content: sealContent },
      aliceSk,
    );
    seal.sig = '0'.repeat(128);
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
    await expect(unwrapNip17Wrap(wrap, bob)).rejects.toThrow(/seal signature is invalid/i);
  });

  it('rejects a rumor whose id does not match its fields', async () => {
    const rumor = createUnsignedKind14({ content: 'original', senderPubKey: alicePk, members: [alicePk, bobPk] });
    const tampered = { ...rumor, content: 'changed', id: rumor.id };
    const seal = await alice.signEvent({
      kind: 13,
      created_at: 1,
      tags: [],
      content: await alice.nip44.encrypt(bobPk, JSON.stringify(tampered)),
      pubkey: alicePk,
    });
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
    await expect(unwrapNip17Wrap(wrap, bob)).rejects.toThrow(/rumor id does not match/i);
  });

  it('fails explicitly when the signer lacks NIP-44 (no kind 4 fallback)', async () => {
    const rumor = createUnsignedKind14({ content: 'no fallback', senderPubKey: alicePk, members: [alicePk, bobPk] });
    const noNip44 = {
      getPublicKey: async () => alicePk,
      signEvent: async (event: UnsignedEvent & { id?: string }) => finalizeEvent(event as UnsignedEvent, aliceSk),
    } as unknown as Nip44Signer;

    await expect(createNip17GiftWraps(rumor, noNip44, [bobPk])).rejects.toThrow(/NIP-44/i);
    const wrap = fixture.optn.wrap_for_bob as unknown as Event;
    await expect(unwrapNip17Wrap(wrap, noNip44)).rejects.toThrow(/NIP-44/i);
    await expect(createKind10050(['wss://relay.paytaca.com'], noNip44)).resolves.toMatchObject({ kind: 10050 });
  });

  it('rejects a signer that signs the seal as a different key', async () => {
    const rumor = createUnsignedKind14({ content: 'wrong signer', senderPubKey: alicePk, members: [alicePk, bobPk] });
    const mismatched = {
      getPublicKey: async () => alicePk,
      signEvent: async (event: UnsignedEvent & { id?: string }) => finalizeEvent(event as UnsignedEvent, bobSk),
      nip44: {
        encrypt: async (peer: string, plaintext: string) => alice.nip44.encrypt(peer, plaintext),
        decrypt: async (peer: string, ciphertext: string) => alice.nip44.decrypt(peer, ciphertext),
      },
    };
    await expect(createNip17GiftWraps(rumor, mismatched, [bobPk])).rejects.toThrow(/Signer pubkey does not match/i);
  });

  it('builds wrapped kind 5 deletion rumors and resolves DM peers', () => {
    const deletion = createDeletionRumor(alicePk, 'c'.repeat(64));
    expect(deletion.kind).toBe(5);
    expect(deletion.tags).toEqual([['e', 'c'.repeat(64)], ['k', '14']]);
    expect(deletion.pubkey).toBe(alicePk);

    const incoming = createUnsignedKind14({ content: 'hi', senderPubKey: alicePk, members: [alicePk, bobPk] });
    expect(nip17ConversationPeer(incoming, bobPk)).toBe(alicePk);
    expect(nip17ConversationPeer(incoming, alicePk)).toBe(bobPk);
    expect(nip17ConversationPeer({ pubkey: alicePk, tags: [['p', alicePk]] }, alicePk)).toBeNull();
  });


  it('builds Paytaca-shaped wrapped reaction and read receipt rumors', async () => {
    const targetId = 'c'.repeat(64);
    const reaction = createReactionRumor({
      senderPubKey: alicePk,
      targetMessageId: targetId,
      targetAuthorPubKey: bobPk,
      emoji: '👍',
      createdAt: 1798831491,
    });
    expect(reaction).toMatchObject({
      kind: NIP17_REACTION_KIND,
      pubkey: alicePk,
      content: '👍',
      tags: [
        ['e', targetId, '', bobPk],
        ['p', bobPk, ''],
        ['k', '14'],
      ],
    });
    expect(reaction.id).toBe(getEventHash(reaction as UnsignedEvent));

    const removal = createReactionRumor({
      senderPubKey: alicePk,
      targetMessageId: targetId,
      targetAuthorPubKey: bobPk,
      emoji: '👍',
      remove: true,
    });
    expect(removal.content).toBe('-👍');

    const receipt = createReadReceiptRumor({
      senderPubKey: bobPk,
      recipientPubKey: alicePk,
      messageIds: ['a'.repeat(64), 'b'.repeat(64), 'a'.repeat(64)],
      createdAt: 1798831500,
    });
    expect(receipt).toMatchObject({
      kind: NIP17_REACTION_KIND,
      pubkey: bobPk,
      content: NIP17_READ_RECEIPT_EMOJI,
      tags: [
        ['e', 'a'.repeat(64), '', alicePk],
        ['e', 'b'.repeat(64), '', alicePk],
        ['p', alicePk, ''],
        ['k', '14'],
        ['nonotif', 'read-receipt'],
      ],
    });

    // Read receipts match Paytaca: one wrap to the sender, no self copy,
    // outer wrap carries nonotif=read-receipt.
    const wraps = await createNip17GiftWraps(receipt, bob, [alicePk], {
      includeSelfCopy: false,
      wrapTags: [['nonotif', 'read-receipt']],
    });
    expect(wraps).toHaveLength(1);
    expect(wraps[0].tags).toEqual([
      ['p', alicePk],
      ['nonotif', 'read-receipt'],
    ]);
    const opened = await unwrapNip17Wrap(wraps[0], alice);
    expect(opened.rumor).toEqual(receipt);

    expect(() => createReactionRumor({
      senderPubKey: alicePk,
      targetMessageId: 'not-an-id',
      targetAuthorPubKey: bobPk,
      emoji: '👍',
    })).toThrow(/64 hex/);
    expect(() => createReactionRumor({
      senderPubKey: alicePk,
      targetMessageId: targetId,
      targetAuthorPubKey: bobPk,
      emoji: '',
    })).toThrow(/emoji/i);
    expect(() => createReadReceiptRumor({
      senderPubKey: bobPk,
      recipientPubKey: alicePk,
      messageIds: [],
    })).toThrow(/message id/i);
  });

  it('validates relay URLs in kind 10050', () => {
    expect(() => buildKind10050Template([])).toThrow(/at least one relay/i);
    expect(buildKind10050Template([
      'wss://relay.paytaca.com',
      'http://bad.example',
      'ws://insecure.example',
      'wss://relay.bchnostr.com',
      'wss://localhost:8080',
      'wss://127.0.0.1:8443',
      'wss://192.168.1.10:7443',
      'wss://relay.paytaca.com',
      'not-a-url',
    ]).tags).toEqual([['relay', 'wss://relay.paytaca.com']]);
    expect(() => buildKind10050Template([
      'ws://insecure.example',
      'wss://relay.bchnostr.com',
      'wss://localhost:8080',
    ])).toThrow(/at least one relay/i);
  });

  it('parseKind10050 drops plain ws and blocklisted relays', () => {
    const bad = finalizeEvent({
      kind: NIP17_DM_RELAY_LIST_KIND,
      created_at: 1,
      tags: [
        ['relay', 'ws://insecure.example'],
        ['relay', 'wss://relay.bchnostr.com'],
        ['relay', 'wss://localhost:8080'],
        ['relay', 'wss://127.0.0.1:8443'],
      ],
      content: '',
    }, aliceSk);
    expect(parseKind10050(bad)).toEqual([]);

    const mixed = finalizeEvent({
      kind: NIP17_DM_RELAY_LIST_KIND,
      created_at: 1,
      tags: [
        ['relay', 'wss://relay.paytaca.com'],
        ['relay', 'ws://insecure.example'],
        ['relay', 'wss://relay.bchnostr.com'],
      ],
      content: '',
    }, aliceSk);
    expect(parseKind10050(mixed)).toEqual(['wss://relay.paytaca.com']);
  });
});

function decoupledSigner(
  identitySigner: Nip44Signer,
  encryptionSecret: Uint8Array,
): Nip44Signer {
  return {
    getPublicKey: () => identitySigner.getPublicKey(),
    signEvent: (event) => identitySigner.signEvent(event),
    nip44: {
      encrypt: async (peer, plaintext) => {
        const key = nip44.v2.utils.getConversationKey(encryptionSecret, peer);
        return nip44.v2.encrypt(plaintext, key);
      },
      decrypt: async (peer, ciphertext) => {
        const key = nip44.v2.utils.getConversationKey(encryptionSecret, peer);
        return nip44.v2.decrypt(ciphertext, key);
      },
    },
  };
}

async function decoupledSenderWrap(
  rumor: Rumor,
  senderIdentitySk: Uint8Array,
  senderEncryptionSk: Uint8Array,
  recipientPk: string,
  sealTags: string[][],
): Promise<Event> {
  const sealed = nip44.v2.encrypt(
    JSON.stringify(rumor),
    nip44.v2.utils.getConversationKey(senderEncryptionSk, recipientPk),
  );
  const seal = finalizeEvent(
    {
      kind: 13,
      created_at: Math.floor(Date.now() / 1000),
      tags: sealTags,
      content: sealed,
    },
    senderIdentitySk,
  );
  const ephemeral = generateSecretKey();
  return finalizeEvent(
    {
      kind: 1059,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['p', recipientPk]],
      content: nip44.v2.encrypt(
        JSON.stringify(seal),
        nip44.v2.utils.getConversationKey(ephemeral, recipientPk),
      ),
    },
    ephemeral,
  );
}

describe('NIP-4E decoupled encryption key compatibility', () => {
  it('parses kind 10044 encryption keys and rejects malformed events', () => {
    const encSk = generateSecretKey();
    const encPk = getPublicKey(encSk);
    const valid = finalizeEvent(
      { kind: NIP17_ENCRYPTION_KEY_KIND, created_at: 1, tags: [['n', encPk]], content: '' },
      aliceSk,
    );
    expect(parseKind10044EncryptionKey(valid)).toBe(encPk);

    const empty = finalizeEvent(
      { kind: NIP17_ENCRYPTION_KEY_KIND, created_at: 1, tags: [], content: '' },
      aliceSk,
    );
    expect(parseKind10044EncryptionKey(empty)).toBeNull();

    const invalidKey = finalizeEvent(
      { kind: NIP17_ENCRYPTION_KEY_KIND, created_at: 1, tags: [['n', 'not-a-pubkey']], content: '' },
      aliceSk,
    );
    expect(() => parseKind10044EncryptionKey(invalidKey)).toThrow(/n tag is invalid/i);

    const duplicate = finalizeEvent(
      { kind: NIP17_ENCRYPTION_KEY_KIND, created_at: 1, tags: [['n', encPk], ['n', encPk]], content: '' },
      aliceSk,
    );
    expect(() => parseKind10044EncryptionKey(duplicate)).toThrow(/multiple n tags/i);

    const wrongKind = finalizeEvent(
      { kind: 10050, created_at: 1, tags: [['n', encPk]], content: '' },
      aliceSk,
    );
    expect(() => parseKind10044EncryptionKey(wrongKind)).toThrow(/unexpected event kind/i);

    const badSig = JSON.parse(JSON.stringify(valid)) as Event;
    badSig.sig = '0'.repeat(128);
    expect(() => parseKind10044EncryptionKey(badSig)).toThrow(/signature is invalid/i);
  });

  it('parses an optional seal encryption key tag', () => {
    const encPk = getPublicKey(generateSecretKey());
    expect(parseSealEncryptionPubkey({ tags: [] })).toBeNull();
    expect(parseSealEncryptionPubkey({ tags: [['n', encPk.toUpperCase()]] })).toBe(encPk);
    expect(() => parseSealEncryptionPubkey({ tags: [['n', 'bad']] })).toThrow(/n tag is invalid/i);
    expect(() => parseSealEncryptionPubkey({ tags: [['n', encPk], ['n', encPk]] }))
      .toThrow(/multiple n tags/i);
  });

  it('encrypts to a recipient kind-10044 encryption key and keeps the wrap p tag on the identity', async () => {
    const bobEncSk = generateSecretKey();
    const bobEncPk = getPublicKey(bobEncSk);
    const bobDecoupled = decoupledSigner(bob, bobEncSk);
    const rumor = createUnsignedKind14({
      content: 'to a decoupled recipient',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const resolved: string[] = [];
    const wraps = await createNip17GiftWraps(rumor, alice, [bobPk], {
      resolveEncryptionPubkey: async (pubkey) => {
        resolved.push(pubkey);
        return pubkey === bobPk ? bobEncPk : null;
      },
    });
    // The sender self copy is not resolved so the current signer can open it.
    expect(resolved).toEqual([bobPk]);
    const forBob = wraps.find((wrap) => wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === bobPk));
    expect(forBob).toBeDefined();
    expect(forBob!.tags).toEqual([['p', bobPk]]);

    const opened = await unwrapNip17Wrap(forBob!, bobDecoupled);
    expect(opened.rumor).toEqual(rumor);
    expect(opened.sealPubkey).toBe(alicePk);
    expect(opened.sealEncryptionPubkey).toBe(alicePk);

    // The recipient's identity key alone cannot open it.
    await expect(unwrapNip17Wrap(forBob!, bob)).rejects.toThrow();

    const forAlice = wraps.find((wrap) => wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === alicePk));
    expect((await unwrapNip17Wrap(forAlice!, alice)).rumor).toEqual(rumor);
  });

  it('falls back to the identity key when kind-10044 resolution is absent, invalid or fails', async () => {
    const rumor = createUnsignedKind14({
      content: 'normal identity fallback',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const resolvers: Array<() => Promise<string | null>> = [
      async () => null,
      async () => 'not-a-pubkey',
      async () => '0'.repeat(64),
      async () => { throw new Error('relay failed'); },
    ];
    for (const resolver of resolvers) {
      const wraps = await createNip17GiftWraps(rumor, alice, [bobPk], {
        resolveEncryptionPubkey: resolver,
      });
      const forBob = wraps.find((wrap) => wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === bobPk));
      const opened = await unwrapNip17Wrap(forBob!, bob);
      expect(opened.rumor).toEqual(rumor);
      expect(opened.sealEncryptionPubkey).toBe(alicePk);
    }
  });

  it('opens a seal with a NIP-4E sender encryption key n tag', async () => {
    const aliceEncSk = generateSecretKey();
    const aliceEncPk = getPublicKey(aliceEncSk);
    const rumor = createUnsignedKind14({
      content: 'from a decoupled sender',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const wrap = await decoupledSenderWrap(rumor, aliceSk, aliceEncSk, bobPk, [['n', aliceEncPk]]);
    const opened = await unwrapNip17Wrap(wrap, bob);
    expect(opened.rumor).toEqual(rumor);
    expect(opened.sealPubkey).toBe(alicePk);
    expect(opened.sealEncryptionPubkey).toBe(aliceEncPk);

    // Without the n tag the seal is encrypted to a key the identity peer cannot match.
    const withoutTag = await decoupledSenderWrap(rumor, aliceSk, aliceEncSk, bobPk, []);
    await expect(unwrapNip17Wrap(withoutTag, bob)).rejects.toThrow();
  });

  it('rejects malformed seal n tags and still authenticates the rumor against the seal signer', async () => {
    const aliceEncSk = generateSecretKey();
    const aliceEncPk = getPublicKey(aliceEncSk);
    const rumor = createUnsignedKind14({
      content: 'seal auth',
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
    });
    const malformed = await decoupledSenderWrap(rumor, aliceSk, aliceEncSk, bobPk, [['n', 'bad']]);
    await expect(unwrapNip17Wrap(malformed, bob)).rejects.toThrow(/n tag is invalid/i);

    const duplicate = await decoupledSenderWrap(
      rumor,
      aliceSk,
      aliceEncSk,
      bobPk,
      [['n', aliceEncPk], ['n', aliceEncPk]],
    );
    await expect(unwrapNip17Wrap(duplicate, bob)).rejects.toThrow(/multiple n tags/i);

    const otherSk = generateSecretKey();
    const otherPk = getPublicKey(otherSk);
    const forgedRumor = createUnsignedKind14({
      content: 'forged sender',
      senderPubKey: otherPk,
      members: [otherPk, bobPk],
    });
    const forged = await decoupledSenderWrap(
      forgedRumor,
      aliceSk,
      aliceEncSk,
      bobPk,
      [['n', aliceEncPk]],
    );
    await expect(unwrapNip17Wrap(forged, bob)).rejects.toThrow(/does not match seal pubkey/i);
  });
});

function verifyWrap(wrap: Event): boolean {
  return verifyEvent(wrap);
}
