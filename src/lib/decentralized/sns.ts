// Solana Name Service (.sol) identity resolution.
//
// Reads the on-chain SNS name account and record account through Solana
// JSON-RPC `getAccountInfo`. Record content is expected to be a UTF-8 text
// record (`npub...`, `nostr:...`, JSON identity, or a URL whose fragment /
// query carries a Nostr identity). No Solana SDK dependency is needed.

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { extractIdentityValue, isRecognizedNostrRecord } from './identity';
import {
  codedError,
  errorCode,
  fetchLimited,
  providerMeta,
  type DecentralizedResolveOutcome,
} from './types';

export const SNS_PROGRAM_ID = 'namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX';
export const SNS_SOL_TLD_PARENT = '58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx';
export const SNS_RPC_URLS = [
  'https://api.mainnet-beta.solana.com',
  'https://solana-rpc.publicnode.com',
] as const;
export const SNS_RECORD_NAMES = ['nostr', '_nostr'] as const;

const TIMEOUT_MS = 9_000;
const MAX_RPC_BYTES = 128 * 1024;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const LOCAL_PART = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

export interface ParsedSnsIdentifier {
  name: string;
  /** Name without the .sol suffix, used for PDA derivation. */
  domain: string;
  localPart: string;
  displayName: string;
}

export function parseSnsIdentifier(raw: string): ParsedSnsIdentifier | null {
  if (typeof raw !== 'string') return null;
  let input = raw.trim().toLowerCase().replace(/^nostr:/, '');
  if (input.startsWith('sns:')) {
    input = input.slice('sns:'.length);
  }
  if (!input) return null;
  let localPart = 'nostr';
  let domain = input;
  if (domain.includes('@')) {
    const at = domain.lastIndexOf('@');
    const local = domain.slice(0, at);
    domain = domain.slice(at + 1);
    if (!local || !LOCAL_PART.test(local)) return null;
    localPart = local;
  }
  domain = domain.replace(/\.$/, '');
  if (!domain.endsWith('.sol')) return null;
  domain = domain.slice(0, -4);
  // SNS supports max two levels: parent or parent.subdomain.
  const labels = domain.split('.');
  if (labels.length < 1 || labels.length > 2) return null;
  if (!labels.every((label) => LABEL.test(label))) return null;
  const full = `${domain}.sol`;
  const displayName = localPart !== 'nostr' ? `${localPart}@${full}` : full;
  return {
    name: full,
    domain,
    localPart,
    displayName,
  };
}

export function looksLikeSnsIdentifier(input: string): boolean {
  return parseSnsIdentifier(input) !== null;
}

export function describeSnsIdentifier(input: string): string {
  return input.includes('@') ? 'Solana Name Service NIP-05' : 'Solana Name Service';
}

export function base58Encode(bytes: Uint8Array): string {
  let value = BigInt(0);
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let out = '';
  while (value > 0n) {
    const rem = Number(value % 58n);
    value /= 58n;
    out = BASE58_ALPHABET[rem] + out;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = '1' + out;
  }
  return out || '1';
}

export function base58Decode(text: string): Uint8Array | null {
  if (!text || [...text].some((c) => !BASE58_ALPHABET.includes(c))) return null;
  let value = BigInt(0);
  for (const char of text) value = value * 58n + BigInt(BASE58_ALPHABET.indexOf(char));
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  for (const char of text) {
    if (char !== '1') break;
    bytes.unshift(0);
  }
  return new Uint8Array(bytes);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function isOnEd25519Curve(bytes: Uint8Array): boolean {
  try {
    ed25519.Point.fromHex(bytesToHex(bytes));
    return true;
  } catch {
    return false;
  }
}

/** Solana `findProgramAddressSync` equivalent (highest bump first). */
export function findProgramAddress(seeds: Uint8Array[], programId: Uint8Array): { address: Uint8Array; bump: number } {
  const programSeed = new TextEncoder().encode('ProgramDerivedAddress');
  for (let bump = 255; bump >= 0; bump--) {
    const candidate = sha256(concatBytes(...seeds, new Uint8Array([bump]), programId, programSeed));
    if (!isOnEd25519Curve(candidate)) return { address: candidate, bump };
  }
  throw new Error('Unable to find a viable program address bump');
}

function hashSnsName(name: string): Uint8Array {
  return sha256(new TextEncoder().encode(`SPL Name Service${name}`));
}

export function deriveSnsDomainAddress(domain: string): string {
  const programId = base58Decode(SNS_PROGRAM_ID)!;
  const solTld = base58Decode(SNS_SOL_TLD_PARENT)!;
  const zeroClass = new Uint8Array(32);
  const parts = domain.split('.');
  const parentHash = hashSnsName(parts[parts.length - 1]);
  const parent = findProgramAddress([parentHash, zeroClass, solTld], programId).address;
  if (parts.length === 1) return base58Encode(parent);
  const childHash = hashSnsName(`\0${parts[0]}`);
  return base58Encode(findProgramAddress([childHash, zeroClass, parent], programId).address);
}

export function deriveSnsRecordAddress(domainAccount: string, recordName: string): string | null {
  const programId = base58Decode(SNS_PROGRAM_ID);
  const nameAccount = base58Decode(domainAccount);
  if (!programId || !nameAccount) return null;
  const seed = new TextEncoder().encode(recordName);
  return base58Encode(findProgramAddress([
    new TextEncoder().encode('record'),
    nameAccount,
    seed,
  ], programId).address);
}

interface SolanaRpcResult {
  value?: { data?: [string, string] | null } | null;
  error?: { message?: string };
}

async function getAccountDataBase64(
  rpcUrl: string,
  address: string,
  signal?: AbortSignal,
): Promise<string | null | 'error'> {
  const response = await fetchLimited(
    rpcUrl,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getAccountInfo',
        params: [address, { encoding: 'base64' }],
      }),
    },
    TIMEOUT_MS,
    MAX_RPC_BYTES,
    signal,
  );
  if (!response.ok) throw codedError('NETWORK', `Solana RPC HTTP ${response.status}`);
  let body: { result?: SolanaRpcResult; error?: { message?: string } };
  try {
    body = JSON.parse(new TextDecoder().decode(response.bytes)) as { result?: SolanaRpcResult; error?: { message?: string } };
  } catch {
    throw codedError('NETWORK', 'Solana RPC returned invalid JSON');
  }
  if (body.error) throw codedError('NETWORK', `Solana RPC error: ${body.error.message || 'unknown'}`);
  const value = body.result?.value;
  if (!value || !value.data) return null;
  return value.data[0];
}

function decodeBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function extractNostrIdentityText(text: string): { pubkey: string; relays: string[] } | null {
  const trimmed = text.replace(/\0+/g, '').trim();
  if (!trimmed) return null;
  const direct = extractIdentityValue(trimmed, '_');
  if (direct) return direct;
  const nostrIndex = trimmed.search(/nostr\s*[:=]\s*/i);
  if (nostrIndex >= 0) {
    const identity = extractIdentityValue(trimmed.slice(nostrIndex), '_');
    if (identity) return identity;
  }
  // SNS records may be stored as JSON objects with a `value` or `content` field.
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      for (const key of ['value', 'content', 'data', 'nostr']) {
        if (typeof record[key] === 'string') {
          const identity = extractIdentityValue(record[key] as string, '_');
          if (identity) return identity;
        }
      }
    }
  } catch { /* not JSON */ }
  return null;
}

function extractRecordIdentity(bytes: Uint8Array): { pubkey: string; relays: string[] } | 'malformed' | null {
  // A real SPL Name Service record account has a binary RecordHeader before
  // the text payload. First try the payload as-is (headerless fixtures and
  // some RPC wrappers), then locate the first meaningful content marker and
  // decode from there so binary header bytes do not hide bare npub/JSON data.
  const fullText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const direct = extractNostrIdentityText(fullText);
  if (direct) return direct;
  const latin = new TextDecoder('latin1').decode(bytes);
  const markers = [
    'nostr:', 'nostr=', 'v=nostr', 'npub1', 'nprofile1', '{"', '{"value"', '{"content"',
  ];
  let earliest = -1;
  for (const marker of markers) {
    const index = latin.indexOf(marker);
    if (index >= 0 && (earliest < 0 || index < earliest)) earliest = index;
  }
  const trySlice = (index: number): { pubkey: string; relays: string[] } | null => {
    if (index < 0) return null;
    const sliced = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(index));
    return extractNostrIdentityText(sliced);
  };
  if (earliest > 0) {
    const identity = trySlice(earliest);
    if (identity) return identity;
  }
  // Also handle a bare 64-hex pubkey record after binary header bytes.
  for (const match of latin.matchAll(/[0-9a-f]{64}/gi)) {
    const index = match.index ?? 0;
    const before = index > 0 ? latin[index - 1] : '';
    const after = index + 64 < latin.length ? latin[index + 64] : '';
    if (/[0-9a-f]/i.test(before) || /[0-9a-f]/i.test(after)) continue;
    const identity = trySlice(index);
    if (identity) return identity;
  }
  if (isRecognizedNostrRecord(fullText.replace(/\0+/g, '').trim())) return 'malformed';
  if (earliest > 0) {
    const sliced = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(earliest));
    if (isRecognizedNostrRecord(sliced.replace(/\0+/g, '').trim())) return 'malformed';
  }
  return null;
}

async function lookupOnRpc(
  rpcUrl: string,
  parsed: ParsedSnsIdentifier,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta('sns');
  const domainAccount = deriveSnsDomainAddress(parsed.domain);
  const domainData = await getAccountDataBase64(rpcUrl, domainAccount, signal);
  if (domainData === 'error') throw codedError('NETWORK', 'Solana RPC error');
  if (!domainData) return { status: 'name-not-found', ...meta, name: parsed.displayName };

  // An explicit local part (alice@bob.sol) must resolve that exact record;
  // never fall back to the domain's default `nostr` record.
  const recordNames = parsed.localPart === 'nostr'
    ? [...SNS_RECORD_NAMES]
    : [parsed.localPart];
  let sawMalformed = false;
  for (const recordName of recordNames) {
    const recordAccount = deriveSnsRecordAddress(domainAccount, recordName);
    if (!recordAccount) continue;
    const data = await getAccountDataBase64(rpcUrl, recordAccount, signal);
    if (!data) continue;
    const bytes = decodeBase64(data);
    if (!bytes) { sawMalformed = true; continue; }
    const identity = extractRecordIdentity(bytes);
    if (identity && identity !== 'malformed') {
      return {
        status: 'success',
        ...meta,
        pubkey: identity.pubkey,
        relays: identity.relays,
        name: parsed.displayName,
        localPart: parsed.localPart,
        displayName: parsed.displayName,
      };
    }
    if (identity === 'malformed') sawMalformed = true;
  }
  if (sawMalformed) {
    return { status: 'malformed-record', ...meta, name: parsed.displayName, message: 'SNS record does not contain a valid Nostr identity' };
  }
  return { status: 'no-nostr-field', ...meta, name: parsed.displayName, localPart: parsed.localPart };
}

export async function resolveSns(
  identifier: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const meta = providerMeta('sns');
  const parsed = parseSnsIdentifier(identifier);
  if (!parsed) return { status: 'not-a-decentralized-name', identifier };
  let lastError: unknown = null;
  let lastNegative: DecentralizedResolveOutcome | null = null;
  let sawTimeout = false;
  for (const rpcUrl of SNS_RPC_URLS) {
    if (signal?.aborted) return { status: 'network-error', ...meta, message: 'aborted' };
    try {
      const result = await lookupOnRpc(rpcUrl, parsed, signal);
      if (result.status === 'success') return result;
      if (
        result.status === 'name-not-found'
        || result.status === 'no-nostr-field'
        || result.status === 'malformed-record'
      ) {
        // Try the next RPC so a stale or inconsistent node cannot mask a
        // valid record; keep the most specific negative for the final reply.
        if (!lastNegative || result.status === 'malformed-record') lastNegative = result;
        continue;
      }
      return result;
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ABORTED') return { status: 'network-error', ...meta, message: 'aborted' };
      if (code === 'TIMEOUT') sawTimeout = true;
      lastError = err;
    }
  }
  if (lastNegative) return lastNegative;
  if (sawTimeout) return { status: 'timeout', ...meta };
  return {
    status: 'servers-unreachable',
    ...meta,
    message: lastError instanceof Error ? lastError.message : 'all Solana RPC endpoints failed',
  };
}

// Helpers used by tests to verify key derivation shape.
export function snsDomainHashHex(domain: string): string {
  return bytesToHex(hashSnsName(domain));
}

export function snsRecordSeedHex(recordName: string): string {
  return bytesToHex(new TextEncoder().encode(recordName));
}
