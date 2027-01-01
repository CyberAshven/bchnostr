// Shared parsing of Nostr identity values returned by naming systems.
//
// Accepted forms:
//   - 64-hex x-only pubkey
//   - npub1... / nprofile1... (NIP-19)
//   - "nostr:<npub>" / "nostr=<npub>" prefixes used by DNS TXT records
//   - JSON strings or objects with a `nostr` field, a `pubkey` field,
//     `{ "names": { "<local>": "<pubkey>" }, "relays": {...} }`, or NIP-05
//     style `{ "names": {...}, "relays": {...} }`.

import { nip19 } from 'nostr-tools';

export interface ExtractedIdentity {
  pubkey: string;
  relays: string[];
}

const HEX64 = /^[0-9a-f]{64}$/i;

export function normalizePubkey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (HEX64.test(trimmed)) return trimmed.toLowerCase();
  if (/^(npub1|nprofile1)[0-9a-z]+$/i.test(trimmed)) {
    try {
      const decoded = nip19.decode(trimmed.toLowerCase());
      if (decoded.type === 'npub' && HEX64.test(decoded.data)) {
        return decoded.data.toLowerCase();
      }
      if (decoded.type === 'nprofile' && HEX64.test(decoded.data.pubkey)) {
        return decoded.data.pubkey.toLowerCase();
      }
    } catch {
      return null;
    }
  }
  return null;
}

function decodeIdentityString(value: string): ExtractedIdentity | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const prefixed = trimmed.replace(/^nostr[:=]\s*/i, '');
  if (/^nprofile1[0-9a-z]+$/i.test(prefixed)) {
    try {
      const decoded = nip19.decode(prefixed.toLowerCase());
      if (decoded.type === 'nprofile' && HEX64.test(decoded.data.pubkey)) {
        const relays = Array.isArray(decoded.data.relays)
          ? decoded.data.relays.filter((r): r is string => typeof r === 'string' && /^wss?:\/\//i.test(r))
          : [];
        return { pubkey: decoded.data.pubkey.toLowerCase(), relays };
      }
    } catch {
      return null;
    }
  }
  const pubkey = normalizePubkey(prefixed);
  if (pubkey) return { pubkey, relays: [] };
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validRelays(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((r): r is string => typeof r === 'string' && /^wss?:\/\//i.test(r));
}

function namedRelays(relaysValue: unknown, pubkey: string): string[] {
  if (Array.isArray(relaysValue)) return validRelays(relaysValue);
  if (!isRecord(relaysValue)) return [];
  return validRelays(relaysValue[pubkey] ?? relaysValue[pubkey.toLowerCase()]);
}

function extractFromObject(
  obj: Record<string, unknown>,
  localPart: string,
): ExtractedIdentity | null {
  // Unwrap a Namecoin / d/ style { nostr: ... } envelope.
  const inner = obj.nostr !== undefined ? obj.nostr : obj;

  if (typeof inner === 'string') {
    if (localPart !== '_') return null;
    return decodeIdentityString(inner);
  }
  if (Array.isArray(inner)) return null;
  if (!isRecord(inner)) return null;

  const directPubkey = normalizePubkey(inner.pubkey);
  if (directPubkey) {
    if (localPart !== '_') return null;
    const relays = Array.isArray(inner.relays)
      ? validRelays(inner.relays)
      : namedRelays(obj.relays, directPubkey);
    return { pubkey: directPubkey, relays };
  }

  const names = isRecord(inner.names) ? inner.names : null;
  if (names) {
    const raw = names[localPart];
    const pubkey = normalizePubkey(raw);
    if (!pubkey) return null;
    const relays = namedRelays(obj.relays ?? inner.relays, pubkey);
    return { pubkey, relays };
  }

  // A NIP-05 document without a nostr wrapper: { names, relays }.
  const nip05Names = isRecord(obj.names) ? obj.names : null;
  if (nip05Names) {
    const pubkey = normalizePubkey(nip05Names[localPart]);
    if (!pubkey) return null;
    return { pubkey, relays: namedRelays(obj.relays, pubkey) };
  }

  return null;
}

/**
 * Extract the identity for localPart from a provider record value.
 * A simple string/npub value only satisfies the root local part "_"; it never
 * answers a named local part that was not explicitly published.
 */
export function extractIdentityValue(value: unknown, localPart = '_'): ExtractedIdentity | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const textIdentity = decodeIdentityString(trimmed);
    if (textIdentity) {
      if (localPart !== '_' && textIdentity.relays.length === 0) return null;
      // A bare npub/hex is the root identity; do not let it answer alice@domain
      // unless it was an nprofile with explicit relays (still root).
      if (localPart !== '_') return null;
      return textIdentity;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return extractFromObject(parsed as Record<string, unknown>, localPart);
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;
  return extractFromObject(value, localPart);
}

/**
 * True when a record value is a well-formed Nostr identity document (single
 * identity or a names map) even if it does not contain an entry for the
 * requested local part. Used to distinguish "no entry for this name" from a
 * genuinely malformed record.
 */
export function isRecognizedNostrRecord(value: unknown): boolean {
  const checkObject = (obj: Record<string, unknown>): boolean => {
    const inner = obj.nostr !== undefined ? obj.nostr : obj;
    if (typeof inner === 'string') return decodeIdentityString(inner) !== null;
    if (!isRecord(inner)) return false;
    if (normalizePubkey(inner.pubkey)) return true;
    if (isRecord(inner.names)) {
      return Object.values(inner.names).some((entry) => normalizePubkey(entry) !== null);
    }
    if (obj.nostr === undefined && isRecord(obj.names)) {
      return Object.values(obj.names).some((entry) => normalizePubkey(entry) !== null);
    }
    return false;
  };
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (decodeIdentityString(trimmed)) return true;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return isRecord(parsed) ? checkObject(parsed) : false;
    } catch {
      return false;
    }
  }
  return isRecord(value) ? checkObject(value) : false;
}

/** Parse a relay list or NIP-19 identity for relay hints, used by tests/UI. */
export function extractRelaysList(value: unknown): string[] {
  return validRelays(value);
}
