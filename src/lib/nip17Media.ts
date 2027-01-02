// NIP-17 kind-15 encrypted file messages compatible with Paytaca Chat.
//
// Paytaca sends kind 15 rumors where:
//   content = SHA-256 hex of the AES-256-GCM encrypted blob
//   tags    = p members, d = base64(aesKey[32] || nonce[12]) (optionally packed
//             mime/size/filename for legacy events), m = mime type, w/h pixels,
//             e reply, thumb = [hash, keyHex, nonceHex, ...]
// The blob is fetched from https://blossom.paytaca.com/<hash> and decrypted
// with the key/nonce carried only inside the encrypted NIP-59 rumor.
//
// Older BCHNostr/OPTN test events used a data: URI directly in content. Both
// forms are accepted when reading.

import { getEventHash, type UnsignedEvent } from 'nostr-tools';
import type { Nip44Signer, Rumor } from './giftwrap';
import { NIP17_FILE_KIND } from './nip17';

export const PAYTACA_BLOSSOM_SERVER = 'https://blossom.paytaca.com';
export const NIP17_UPLOAD_BLOSSOM_SERVER = 'https://blossom.primal.net';

export interface Nip17FileThumb {
  hash: string;
  aesKeyHex: string;
  nonceHex: string;
}

export interface Nip17FileInfo {
  type: 'paytaca' | 'inline';
  url?: string;
  dataUrl?: string;
  hash?: string;
  aesKeyHex?: string;
  nonceHex?: string;
  mimeType: string;
  fileName?: string;
  size?: number;
  width?: number;
  height?: number;
  thumb?: Nip17FileThumb;
}

const HEX64 = /^[0-9a-f]{64}$/i;
const HEX64_ANY = /^[0-9a-f]{64}$/i;
const HEX24 = /^[0-9a-f]{24}$/i;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) throw new Error('Invalid hex string');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function findTag(tags: readonly (readonly string[])[], name: string): readonly string[] | undefined {
  return tags.find((tag) => Array.isArray(tag) && tag[0] === name);
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function parseDKeyNonce(d: string | undefined): {
  aesKeyHex: string;
  nonceHex: string;
  mimeType?: string;
  size?: number;
  fileName?: string;
} | null {
  if (!d) return null;
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(d);
  } catch {
    return null;
  }
  if (bytes.length < 44) return null;
  const aesKeyHex = bytesToHex(bytes.slice(0, 32));
  const nonceHex = bytesToHex(bytes.slice(32, 44));
  const result: { aesKeyHex: string; nonceHex: string; mimeType?: string; size?: number; fileName?: string } = {
    aesKeyHex,
    nonceHex,
  };
  if (bytes.length > 44) {
    try {
      const mimeLen = bytes[44];
      if (mimeLen > 0 && bytes.length >= 45 + mimeLen) {
        result.mimeType = new TextDecoder().decode(bytes.slice(45, 45 + mimeLen));
      }
      let pos = 45 + mimeLen;
      if (bytes.length >= pos + 4) {
        const view = new DataView(bytes.buffer, bytes.byteOffset + pos, 4);
        result.size = view.getUint32(0, false);
        pos += 4;
        if (bytes.length > pos) {
          const nameLen = bytes[pos];
          if (nameLen > 0 && bytes.length >= pos + 1 + nameLen) {
            result.fileName = new TextDecoder().decode(bytes.slice(pos + 1, pos + 1 + nameLen));
          }
        }
      }
    } catch {
      /* legacy packed suffix is optional */
    }
  }
  return result;
}

/** Parse a kind-15 rumor into displayable file metadata, or null if unsupported. */
export function parseKind15FileRumor(
  rumor: Pick<Rumor, 'kind' | 'content' | 'tags'>,
): Nip17FileInfo | null {
  if (!rumor || rumor.kind !== NIP17_FILE_KIND || typeof rumor.content !== 'string') return null;
  const tags = Array.isArray(rumor.tags) ? rumor.tags : [];
  const content = rumor.content.trim();
  if (!content) return null;

  const mimeTag = findTag(tags, 'm')?.[1] || findTag(tags, 'file-type')?.[1] || '';
  const nameTag = findTag(tags, 'file-name')?.[1] || findTag(tags, 'filename')?.[1] || '';
  const width = parsePositiveInt(findTag(tags, 'w')?.[1]);
  const height = parsePositiveInt(findTag(tags, 'h')?.[1]);

  const dataMatch = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(?:;[^,]*)?,/i.exec(content);
  if (dataMatch) {
    return {
      type: 'inline',
      dataUrl: content,
      mimeType: mimeTag || dataMatch[1] || 'application/octet-stream',
      fileName: nameTag || undefined,
      width,
      height,
    };
  }

  const dTag = findTag(tags, 'd')?.[1];
  const keyInfo = parseDKeyNonce(dTag);
  if (!keyInfo) return null;
  const mimeType = mimeTag || keyInfo.mimeType || 'application/octet-stream';

  const thumbTag = findTag(tags, 'thumb');
  let thumb: Nip17FileThumb | undefined;
  if (
    thumbTag
    && typeof thumbTag[1] === 'string' && HEX64_ANY.test(thumbTag[1])
    && typeof thumbTag[2] === 'string' && HEX64_ANY.test(thumbTag[2])
    && typeof thumbTag[3] === 'string' && HEX24.test(thumbTag[3])
  ) {
    thumb = {
      hash: thumbTag[1].toLowerCase(),
      aesKeyHex: thumbTag[2].toLowerCase(),
      nonceHex: thumbTag[3].toLowerCase(),
    };
  }

  if (HEX64.test(content)) {
    const hash = content.toLowerCase();
    return {
      type: 'paytaca',
      hash,
      url: `${PAYTACA_BLOSSOM_SERVER}/${hash}`,
      aesKeyHex: keyInfo.aesKeyHex,
      nonceHex: keyInfo.nonceHex,
      mimeType,
      fileName: nameTag || keyInfo.fileName || undefined,
      size: keyInfo.size,
      width,
      height,
      thumb,
    };
  }

  if (/^https:\/\//i.test(content)) {
    return {
      type: 'paytaca',
      url: content,
      aesKeyHex: keyInfo.aesKeyHex,
      nonceHex: keyInfo.nonceHex,
      mimeType,
      fileName: nameTag || keyInfo.fileName || undefined,
      size: keyInfo.size,
      width,
      height,
      thumb,
    };
  }

  return null;
}

export interface EncryptedNip17File {
  encrypted: Uint8Array;
  aesKeyHex: string;
  nonceHex: string;
  hash: string;
  mimeType: string;
  size: number;
}

/** Encrypt file bytes with AES-256-GCM using a fresh key/nonce. */
export async function encryptNip17File(
  data: Uint8Array,
  mimeType: string,
): Promise<EncryptedNip17File> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('WebCrypto is unavailable for encrypting file messages');
  }
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    key,
    data as unknown as BufferSource,
  );
  const encrypted = new Uint8Array(encryptedBuffer);
  const exported = await crypto.subtle.exportKey('raw', key);
  const digest = await crypto.subtle.digest('SHA-256', encrypted as unknown as BufferSource);
  return {
    encrypted,
    aesKeyHex: bytesToHex(new Uint8Array(exported)),
    nonceHex: bytesToHex(nonce),
    hash: bytesToHex(new Uint8Array(digest)),
    mimeType: mimeType || 'application/octet-stream',
    size: data.byteLength,
  };
}

export interface CreateKind15FileRumorInput {
  senderPubKey: string;
  members: string[];
  hash: string;
  aesKeyHex: string;
  nonceHex: string;
  mimeType?: string;
  width?: number;
  height?: number;
  replyTo?: string;
  thumb?: Nip17FileThumb;
  createdAt?: number;
  /** When set, content is this https URL instead of the hash (Paytaca accepts both). */
  contentUrl?: string;
}

/** Unsigned kind-15 file rumor in the exact minimal format Paytaca parses. */
export function createKind15FileRumor({
  senderPubKey,
  members,
  hash,
  aesKeyHex,
  nonceHex,
  mimeType,
  width,
  height,
  replyTo,
  thumb,
  createdAt,
  contentUrl,
}: CreateKind15FileRumorInput): Rumor {
  const sender = senderPubKey.trim().toLowerCase();
  if (!HEX64.test(sender)) throw new Error('sender pubkey must be 64 hex characters');
  if (!HEX64.test(hash)) throw new Error('file hash must be 64 hex characters');
  if (contentUrl !== undefined && !/^https:\/\//i.test(contentUrl)) {
    throw new Error('file contentUrl must be https');
  }
  if (!HEX64.test(aesKeyHex)) throw new Error('aes key must be 64 hex characters');
  if (!HEX24.test(nonceHex)) throw new Error('nonce must be 24 hex characters');

  const tags: string[][] = [];
  const seen = new Set<string>();
  for (const raw of members) {
    const member = raw.trim().toLowerCase();
    if (!HEX64.test(member)) throw new Error('member pubkey must be 64 hex characters');
    if (member === sender || seen.has(member)) continue;
    seen.add(member);
    tags.push(['p', member]);
  }
  const keyBytes = hexToBytes(aesKeyHex);
  const nonceBytes = hexToBytes(nonceHex);
  const packed = new Uint8Array(44);
  packed.set(keyBytes, 0);
  packed.set(nonceBytes, 32);
  tags.push(['d', bytesToBase64(packed)]);
  if (mimeType) tags.push(['m', mimeType]);
  if (width) tags.push(['w', String(Math.round(width))]);
  if (height) tags.push(['h', String(Math.round(height))]);
  if (replyTo) {
    tags.push(['e', replyTo, '', 'reply']);
  }
  if (thumb) {
    tags.push(['thumb', thumb.hash, thumb.aesKeyHex, thumb.nonceHex]);
  }
  const base: UnsignedEvent = {
    kind: NIP17_FILE_KIND,
    pubkey: sender,
    created_at: createdAt ?? Math.floor(Date.now() / 1000),
    content: contentUrl ?? hash.toLowerCase(),
    tags,
  };
  return { ...base, id: getEventHash(base) };
}

async function decryptAesGcm(encrypted: Uint8Array, aesKeyHex: string, nonceHex: string): Promise<Uint8Array> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('WebCrypto is unavailable for decrypting file messages');
  }
  const key = await crypto.subtle.importKey(
    'raw',
    hexToBytes(aesKeyHex) as unknown as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: hexToBytes(nonceHex) as unknown as BufferSource },
    key,
    encrypted as unknown as BufferSource,
  );
  return new Uint8Array(plain);
}

/** Download and decrypt a Paytaca-style encrypted Blossom file. */
export async function decryptKind15File(
  info: Nip17FileInfo,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  if (info.type !== 'paytaca') throw new Error('Not an encrypted Blossom file');
  if (!info.url || !info.aesKeyHex || !info.nonceHex) {
    throw new Error('File message is missing decryption metadata');
  }
  const res = await fetchImpl(info.url);
  if (!res.ok) throw new Error(`Blossom download failed: ${res.status}`);
  const encrypted = new Uint8Array(await res.arrayBuffer());
  return decryptAesGcm(encrypted, info.aesKeyHex, info.nonceHex);
}

/**
 * Upload an AES-encrypted blob to Blossom with a BUD-02 kind 24242 auth event.
 * Defaults to blossom.primal.net because blossom.paytaca.com rejects uploads
 * from pubkeys outside its allowlist; Paytaca accepts the returned https URL
 * as kind-15 content.
 */
export async function uploadEncryptedFileToBlossom(
  encrypted: Uint8Array,
  hashHex: string,
  signer: Pick<Nip44Signer, 'getPublicKey' | 'signEvent'>,
  serverUrl = NIP17_UPLOAD_BLOSSOM_SERVER,
): Promise<string> {
  const server = serverUrl.replace(/\/+$/, '');
  if (!/^https:\/\//i.test(server)) throw new Error('Blossom server must use https');
  const uploadUrl = `${server}/upload`;
  const pubkey = (await signer.getPublicKey()).toLowerCase();
  const unsigned: UnsignedEvent = {
    kind: 24242,
    pubkey,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['u', uploadUrl],
      ['method', 'PUT'],
      ['payload', hashHex.toLowerCase()],
      ['t', 'upload'],
      ['action', 'upload'],
      ['x', hashHex.toLowerCase()],
      ['expiration', String(Math.floor(Date.now() / 1000) + 300)],
    ],
    content: '',
  };
  const signed = await signer.signEvent({ ...unsigned, id: getEventHash(unsigned) });
  if (!signed) throw new Error('Signer returned no Blossom auth event');
  const auth = bytesToBase64(new TextEncoder().encode(JSON.stringify(signed)));
  const body = new Uint8Array(encrypted);
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Nostr ${auth}`,
      'Content-Type': 'application/octet-stream',
    },
    body: body as unknown as BodyInit,
  });
  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch { /* ignore */ }
    throw new Error(`Blossom upload failed: ${res.status}${detail ? ` ${detail.slice(0, 200)}` : ''}`);
  }
  let uploadedUrl = '';
  try {
    const body = await res.json() as { url?: unknown };
    if (typeof body?.url === 'string' && /^https:\/\//i.test(body.url)) uploadedUrl = body.url;
  } catch {
    /* servers may omit JSON */
  }
  return uploadedUrl || `${server}/${hashHex.toLowerCase()}`;
}

export const NIP17_UPLOAD_NIP96_ENDPOINT = 'https://nostr.download/n96';

/**
 * Upload encrypted bytes through NIP-96 (nostr.download) and return the https
 * file URL. Paytaca accepts an https URL as kind-15 content, and unlike
 * blossom.paytaca.com or media Blossom servers this endpoint accepts arbitrary
 * encrypted binary payloads without sniffing them as unsupported media.
 */
export async function uploadEncryptedFileToNip96(
  encrypted: Uint8Array,
  hashHex: string,
  signer: Pick<Nip44Signer, 'getPublicKey' | 'signEvent'>,
  endpoint = NIP17_UPLOAD_NIP96_ENDPOINT,
): Promise<string> {
  if (!/^https:\/\//i.test(endpoint)) throw new Error('NIP-96 endpoint must use https');
  const pubkey = (await signer.getPublicKey()).toLowerCase();
  const unsigned: UnsignedEvent = {
    kind: 27235,
    pubkey,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['u', endpoint],
      ['method', 'POST'],
    ],
    content: '',
  };
  const signed = await signer.signEvent({ ...unsigned, id: getEventHash(unsigned) });
  if (!signed) throw new Error('Signer returned no NIP-96 auth event');
  const auth = bytesToBase64(new TextEncoder().encode(JSON.stringify(signed)));
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(encrypted) as unknown as BlobPart], { type: 'application/octet-stream' }),
    `${hashHex.toLowerCase()}.bin`,
  );
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Nostr ${auth}` },
    body: form,
  });
  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch { /* ignore */ }
    throw new Error(`NIP-96 upload failed: ${res.status}${detail ? ` ${detail.slice(0, 200)}` : ''}`);
  }
  interface Nip96Response {
    url?: unknown;
    nip94_event?: { tags?: Array<[string, string]> };
  }
  let data: Nip96Response | null = null;
  try {
    const parsed: unknown = await res.json();
    data = parsed && typeof parsed === 'object' ? parsed as Nip96Response : null;
  } catch {
    data = null;
  }
  const tags = data?.nip94_event?.tags;
  const tagUrl = Array.isArray(tags)
    ? tags.find((tag) => Array.isArray(tag) && tag[0] === 'url' && typeof tag[1] === 'string')?.[1]
    : undefined;
  const responseUrl = data?.url;
  const url = typeof responseUrl === 'string' ? responseUrl : tagUrl;
  if (!url || !/^https:\/\//i.test(url)) {
    throw new Error('NIP-96 upload response did not include an https file URL');
  }
  return url;
}
