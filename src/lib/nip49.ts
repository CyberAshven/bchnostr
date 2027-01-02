// NIP-49 Private Key Encryption (`ncryptsec`).
//
// Thin validation wrapper around nostr-tools' implementation so export and
// import paths use the same normalized password and explicit errors.

import { decrypt, encrypt } from 'nostr-tools/nip49';
import type { Ncryptsec } from 'nostr-tools/nip19';

export const NCRYPTSEC_DEFAULT_LOG_N = 16;
export const NCRYPTSEC_MIN_LOG_N = 12;
export const NCRYPTSEC_MAX_LOG_N = 22;

export function isNcryptsec(value: string | null | undefined): value is Ncryptsec {
  return typeof value === 'string' && /^ncryptsec1[02-9ac-hj-np-z]+$/i.test(value.trim());
}

export function exportNcryptsec(
  secretKey: Uint8Array,
  password: string,
  logN = NCRYPTSEC_DEFAULT_LOG_N,
  keySecurityByte: 0 | 1 | 2 = 2,
): Ncryptsec {
  if (!(secretKey instanceof Uint8Array) || secretKey.length !== 32) {
    throw new Error('Secret key must be 32 bytes');
  }
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('A password is required to encrypt the key');
  }
  if (!Number.isInteger(logN) || logN < NCRYPTSEC_MIN_LOG_N || logN > NCRYPTSEC_MAX_LOG_N) {
    throw new Error(`logN must be an integer from ${NCRYPTSEC_MIN_LOG_N} to ${NCRYPTSEC_MAX_LOG_N}`);
  }
  return encrypt(secretKey, password.normalize('NFKC'), logN, keySecurityByte);
}

export function importNcryptsec(ncryptsec: string, password: string): Uint8Array {
  if (!isNcryptsec(ncryptsec)) throw new Error('Invalid ncryptsec value');
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('A password is required to decrypt the key');
  }
  return decrypt(ncryptsec.trim(), password.normalize('NFKC'));
}
