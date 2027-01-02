import { describe, expect, it, vi } from 'vitest';
import { getEventHash, verifyEvent, type Event, type UnsignedEvent } from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import { createNsecSigner } from './nsecSigner';
import {
  createKind15FileRumor,
  decryptKind15File,
  encryptNip17File,
  parseKind15FileRumor,
  PAYTACA_BLOSSOM_SERVER,
  uploadEncryptedFileToBlossom,
} from './nip17Media';

const aliceSk = hexToBytes('11'.repeat(32));
const bobSk = hexToBytes('22'.repeat(32));
const alice = createNsecSigner(aliceSk);
const alicePk = await alice.getPublicKey();
const bobPk = (await createNsecSigner(bobSk).getPublicKey());

describe('NIP-17 kind 15 Paytaca media', () => {
  it('encrypts, builds the Paytaca wire format and decrypts round trip', async () => {
    const plain = new TextEncoder().encode('hello encrypted blossom file');
    const enc = await encryptNip17File(plain, 'text/plain');
    const rumor = createKind15FileRumor({
      senderPubKey: alicePk,
      members: [alicePk, bobPk],
      hash: enc.hash,
      aesKeyHex: enc.aesKeyHex,
      nonceHex: enc.nonceHex,
      mimeType: 'text/plain',
      width: 64,
      height: 32,
      replyTo: 'd'.repeat(64),
      createdAt: 1798831491,
    });
    expect(rumor.kind).toBe(15);
    expect(rumor.content).toBe(enc.hash);
    expect(rumor.pubkey).toBe(alicePk);
    expect(rumor.tags.map((t) => t[0])).toEqual(['p', 'd', 'm', 'w', 'h', 'e']);
    expect(rumor.tags.find((t) => t[0] === 'p')).toEqual(['p', bobPk]);
    expect(rumor.tags.find((t) => t[0] === 'e')).toEqual(['e', 'd'.repeat(64), '', 'reply']);
    expect(rumor.id).toBe(getEventHash(rumor as UnsignedEvent));

    const info = parseKind15FileRumor(rumor);
    expect(info).toEqual({
      type: 'paytaca',
      hash: enc.hash,
      url: `${PAYTACA_BLOSSOM_SERVER}/${enc.hash}`,
      aesKeyHex: enc.aesKeyHex,
      nonceHex: enc.nonceHex,
      mimeType: 'text/plain',
      fileName: undefined,
      size: undefined,
      width: 64,
      height: 32,
      thumb: undefined,
    });

    const fakeFetch = vi.fn(async () => new Response(new Uint8Array(enc.encrypted), { status: 200 })) as unknown as typeof fetch;
    const decrypted = await decryptKind15File(info!, fakeFetch);
    expect(new TextDecoder().decode(decrypted)).toBe('hello encrypted blossom file');
    expect(fakeFetch).toHaveBeenCalledWith(`${PAYTACA_BLOSSOM_SERVER}/${enc.hash}`);
  });

  it('parses legacy packed d-tags with mime, size and filename', () => {
    const key = new Uint8Array(32).fill(7);
    const nonce = new Uint8Array(12).fill(9);
    const mime = new TextEncoder().encode('application/pdf');
    const name = new TextEncoder().encode('report.pdf');
    const packed = new Uint8Array(44 + 1 + mime.length + 4 + 1 + name.length);
    packed.set(key, 0);
    packed.set(nonce, 32);
    packed[44] = mime.length;
    packed.set(mime, 45);
    let pos = 45 + mime.length;
    new DataView(packed.buffer).setUint32(pos, 1234, false);
    pos += 4;
    packed[pos] = name.length;
    packed.set(name, pos + 1);
    const d = btoa(String.fromCharCode(...packed));
    const hash = 'e'.repeat(64);
    const thumbHash = 'f'.repeat(64);
    const thumbKey = '1'.repeat(64);
    const thumbNonce = '2'.repeat(24);
    const rumor = {
      kind: 15,
      content: hash,
      tags: [
        ['p', bobPk],
        ['d', d],
        ['thumb', thumbHash, thumbKey, thumbNonce],
      ],
    };
    const info = parseKind15FileRumor(rumor);
    expect(info).toMatchObject({
      type: 'paytaca',
      hash,
      aesKeyHex: '07'.repeat(32),
      nonceHex: '09'.repeat(12),
      mimeType: 'application/pdf',
      size: 1234,
      fileName: 'report.pdf',
      thumb: { hash: thumbHash, aesKeyHex: thumbKey, nonceHex: thumbNonce },
    });
  });

  it('accepts inline data URIs and rejects unsupported legacy link files', () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
    expect(parseKind15FileRumor({
      kind: 15,
      content: dataUrl,
      tags: [['file-type', 'image/png'], ['p', bobPk]],
    })).toMatchObject({ type: 'inline', dataUrl, mimeType: 'image/png' });
    expect(parseKind15FileRumor({
      kind: 15,
      content: 'https://cdn.example/photo.png',
      tags: [['file-type', 'image/png'], ['p', bobPk]],
    })).toBeNull();
    expect(parseKind15FileRumor({
      kind: 15,
      content: 'e'.repeat(64),
      tags: [['p', bobPk], ['d', 'not-base64!']],
    })).toBeNull();
    expect(parseKind15FileRumor({ kind: 14, content: dataUrl, tags: [] })).toBeNull();
  });

  it('uploads encrypted bytes with a Blossom auth event carrying action and t tags', async () => {
    const enc = await encryptNip17File(new Uint8Array([1, 2, 3, 4]), 'application/octet-stream');
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(JSON.stringify({ sha256: enc.hash, url: `${PAYTACA_BLOSSOM_SERVER}/${enc.hash}` }), { status: 200 });
    }) as unknown as typeof fetch;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch;
    try {
      const url = await uploadEncryptedFileToBlossom(enc.encrypted, enc.hash, alice);
      expect(url).toBe(`${PAYTACA_BLOSSOM_SERVER}/${enc.hash}`);
      expect(capturedUrl).toBe(`${PAYTACA_BLOSSOM_SERVER}/upload`);
      expect(capturedInit?.method).toBe('PUT');
      const headers = capturedInit?.headers as Record<string, string>;
      expect(headers['Content-Type']).toBe('application/octet-stream');
      const auth = headers.Authorization.match(/^Nostr (.+)$/)?.[1];
      expect(auth).toBeTruthy();
      const event = JSON.parse(atob(auth!)) as Event;
      expect(event.kind).toBe(24242);
      expect(verifyEvent(event)).toBe(true);
      expect(event.tags).toContainEqual(['t', 'upload']);
      expect(event.tags).toContainEqual(['action', 'upload']);
      expect(event.tags).toContainEqual(['x', enc.hash]);
      expect(event.tags).toContainEqual(['payload', enc.hash]);
      expect(event.tags.some((t) => t[0] === 'expiration')).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
