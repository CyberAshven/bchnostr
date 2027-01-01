import { describe, it, expect, afterEach } from 'vitest';
import { generateSecretKey, getPublicKey, nip44, finalizeEvent, type Event } from 'nostr-tools';
import { createNsecSigner } from './nsecSigner';
import { giftWrap, unwrapGift, GIFT_WRAP_KIND, SEAL_KIND, type Nip44Signer } from './giftwrap';

// Install a given signer as window.nostr for the duration of a test.
function setSigner(signer: Nip44Signer | undefined) {
  Object.defineProperty(window, 'nostr', {
    configurable: true,
    writable: true,
    value: signer,
  });
}

afterEach(() => {
  setSigner(undefined);
});

describe('nsec signer NIP-44 v2', () => {
  it('round-trips encryption and decryption between two keys', async () => {
    const aliceSk = generateSecretKey();
    const bobSk = generateSecretKey();
    const alicePub = getPublicKey(aliceSk);
    const bobPub = getPublicKey(bobSk);

    const alice = createNsecSigner(aliceSk);
    const bob = createNsecSigner(bobSk);

    const plaintext = 'bitcoincash:qr-private-payout-address-xyz';
    const ciphertext = await alice.nip44.encrypt(bobPub, plaintext);

    // Ciphertext must be genuine NIP-44 v2 (base64, version byte 2), not NIP-04.
    expect(ciphertext).not.toContain('?iv='); // NIP-04 marker
    const decrypted = await bob.nip44.decrypt(alicePub, ciphertext);
    expect(decrypted).toBe(plaintext);
  });

  it('is interoperable with nostr-tools nip44 directly', async () => {
    const aliceSk = generateSecretKey();
    const bobSk = generateSecretKey();
    const alicePub = getPublicKey(aliceSk);
    const bobPub = getPublicKey(bobSk);

    const alice = createNsecSigner(aliceSk);
    const ciphertext = await alice.nip44.encrypt(bobPub, 'hello interop');

    // Decrypt with raw nostr-tools using Bob's key — proves wire compatibility.
    const key = nip44.v2.utils.getConversationKey(bobSk, alicePub);
    expect(nip44.v2.decrypt(ciphertext, key)).toBe('hello interop');
  });

  it('fails explicitly on NIP-04 ciphertext (no silent fallback)', async () => {
    const aliceSk = generateSecretKey();
    const bobSk = generateSecretKey();
    const alicePub = getPublicKey(aliceSk);
    const bob = createNsecSigner(bobSk);
    // A NIP-04 style payload is not valid NIP-44; decrypt must throw.
    await expect(bob.nip44.decrypt(alicePub, 'abcd?iv=efgh')).rejects.toThrow();
  });
});

describe('NIP-59 gift wrap', () => {
  it('wraps and unwraps a private message end to end', async () => {
    const senderSk = generateSecretKey();
    const recipientSk = generateSecretKey();
    const senderPub = getPublicKey(senderSk);
    const recipientPub = getPublicKey(recipientSk);

    const sender = createNsecSigner(senderSk);
    const recipient = createNsecSigner(recipientSk);

    // Sender wraps.
    setSigner(sender);
    const payload = JSON.stringify({ payout_address: 'bitcoincash:qsecret', ref: 'abc' });
    const wrap = await giftWrap(recipientPub, payload, 14, [['t', 'bch-missions']]);

    // Public wrap leaks nothing sensitive.
    expect(wrap.kind).toBe(GIFT_WRAP_KIND);
    expect(wrap.pubkey).not.toBe(senderPub); // ephemeral author hides the sender
    expect(wrap.tags).toEqual([['p', recipientPub]]);
    expect(wrap.content).not.toContain('qsecret');
    expect(wrap.content).not.toContain('bch-missions');

    // Recipient unwraps.
    setSigner(recipient);
    const rumor = await unwrapGift(wrap);
    expect(rumor.pubkey).toBe(senderPub); // authenticated sender
    expect(rumor.kind).toBe(14);
    expect(JSON.parse(rumor.content)).toEqual({ payout_address: 'bitcoincash:qsecret', ref: 'abc' });
    expect(rumor.tags).toEqual([['t', 'bch-missions']]);
  });

  it('rejects a wrap of the wrong kind', async () => {
    const recipient = createNsecSigner(generateSecretKey());
    setSigner(recipient);
    const notAWrap = { kind: 1, pubkey: 'x', content: '', tags: [], created_at: 0, id: 'x', sig: 'x' } as Event;
    await expect(unwrapGift(notAWrap)).rejects.toThrow(/unexpected wrap kind/i);
  });

  it('rejects a wrap whose seal has an invalid signature', async () => {
    const senderSk = generateSecretKey();
    const recipientSk = generateSecretKey();
    const recipientPub = getPublicKey(recipientSk);

    // Forge a "seal" with a tampered signature but valid structure.
    const forgedSeal = finalizeEvent(
      { kind: SEAL_KIND, created_at: 0, tags: [], content: 'x' },
      senderSk,
    );
    forgedSeal.sig = '0'.repeat(128); // break the signature

    // Wrap the forged seal under an ephemeral key (as a real wrap would).
    const ephemeralSk = generateSecretKey();
    const wrapKey = nip44.v2.utils.getConversationKey(ephemeralSk, recipientPub);
    const wrapContent = nip44.v2.encrypt(JSON.stringify(forgedSeal), wrapKey);
    const wrap = finalizeEvent(
      { kind: GIFT_WRAP_KIND, created_at: 0, tags: [['p', recipientPub]], content: wrapContent },
      ephemeralSk,
    );

    setSigner(createNsecSigner(recipientSk));
    await expect(unwrapGift(wrap)).rejects.toThrow(/seal signature is invalid/i);
  });

  it('throws when no signer is available', async () => {
    setSigner(undefined);
    await expect(giftWrap('deadbeef', 'x')).rejects.toThrow(/No Nostr signer/i);
  });

  it('throws when the signer lacks NIP-44 support', async () => {
    setSigner({
      getPublicKey: async () => 'ab'.repeat(32),
      signEvent: async (e: unknown) => ({ ...(e as object), sig: '' } as Event),
      // no nip44
    } as unknown as Nip44Signer);
    await expect(giftWrap('deadbeef', 'x')).rejects.toThrow(/NIP-44/i);
  });
});
