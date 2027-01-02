// NIP-24 Extra metadata fields and tags (kind 0 profile extras).

import { safeUrl, safeUrlLoose } from './podcast';

export const PROFILE_DEPRECATED_FIELDS = ['displayName', 'username'] as const;

// Identity fields that should survive a partial re-publish of kind 0.
// Optional presentation fields such as website and banner are intentionally
// NOT sticky so a remote deletion is respected.
export const PROFILE_STICKY_FIELDS = [
  'name',
  'display_name',
  'nip05',
  'picture',
] as const;

export interface Birthday {
  year?: number;
  month?: number;
  day?: number;
}

export interface ProfileMetadata {
  name?: string;
  display_name?: string;
  about?: string;
  picture?: string;
  banner?: string;
  website?: string;
  bot?: boolean;
  birthday?: Birthday;
  nip05?: string;
  lud06?: string;
  lud16?: string;
  bch_address?: string;
  cashaddr?: string;
  [key: string]: unknown;
}

export interface HydratedProfileCache {
  name?: string;
  display_name?: string;
  picture?: string;
  about?: string;
  banner?: string;
  nip05?: string;
  lud16?: string;
  website?: string;
  bot?: boolean;
  birthday?: Birthday | null;
  bchAddress?: string;
  [key: string]: unknown;
}

export interface ProfileMetadataPatch {
  name?: string;
  display_name?: string;
  about?: string;
  picture?: string;
  banner?: string;
  website?: string;
  bot?: boolean;
  /** Pass null to clear an existing birthday. */
  birthday?: Birthday | null;
  nip05?: string;
  lud06?: string;
  lud16?: string;
  bch_address?: string;
  cashaddr?: string;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const MAX_NAME_LENGTH = 100;
const MAX_ABOUT_LENGTH = 5000;
const MIN_BIRTH_YEAR = 1900;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function currentYear(): number {
  return new Date().getFullYear();
}

function daysInMonth(month: number, year: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

interface SanitizedBirthday {
  ok: boolean;
  birthday?: Birthday;
}

function sanitizeBirthday(value: unknown): SanitizedBirthday {
  if (!isRecord(value)) return { ok: false };
  let valid = true;
  let hasField = false;
  const birthday: Birthday = {};
  if (value.year !== undefined && value.year !== null) {
    if (typeof value.year !== 'number' || !Number.isInteger(value.year)
      || value.year < MIN_BIRTH_YEAR || value.year > currentYear()) {
      valid = false;
    } else {
      birthday.year = value.year;
      hasField = true;
    }
  }
  if (value.month !== undefined && value.month !== null) {
    if (typeof value.month !== 'number' || !Number.isInteger(value.month)
      || value.month < 1 || value.month > 12) {
      valid = false;
    } else {
      birthday.month = value.month;
      hasField = true;
    }
  }
  if (value.day !== undefined && value.day !== null) {
    if (typeof value.day !== 'number' || !Number.isInteger(value.day)
      || value.day < 1 || value.day > 31) {
      valid = false;
    } else {
      birthday.day = value.day;
      hasField = true;
    }
  }
  if (valid && birthday.month !== undefined && birthday.day !== undefined) {
    // Without a year, allow Feb 29 (a leap year is used only for the bound).
    const maxDay = daysInMonth(birthday.month, birthday.year ?? 2024);
    if (birthday.day > maxDay) valid = false;
  }
  if (!valid) return { ok: false };
  return hasField ? { ok: true, birthday } : { ok: true };
}

/** Parse a NIP-24 birthday object. Returns null for malformed or empty objects. */
export function parseBirthday(value: unknown): Birthday | null {
  const result = sanitizeBirthday(value);
  return result.ok && result.birthday ? result.birthday : null;
}

/** Validate a NIP-24 birthday object. Empty objects are not valid birthdays. */
export function validateBirthday(value: unknown): boolean {
  const result = sanitizeBirthday(value);
  return result.ok && result.birthday !== undefined;
}

/** Human-readable birthday for profile display. */
export function formatBirthday(birthday: Birthday | null | undefined): string | null {
  if (!birthday || typeof birthday !== 'object') return null;
  const { year, month, day } = birthday;
  if (year === undefined && month === undefined && day === undefined) return null;
  const monthName = month !== undefined && month >= 1 && month <= 12
    ? MONTH_NAMES[month - 1]
    : undefined;
  if (monthName && day !== undefined && year !== undefined) return `${monthName} ${day}, ${year}`;
  if (monthName && day !== undefined) return `${monthName} ${day}`;
  if (monthName && year !== undefined) return `${monthName} ${year}`;
  if (monthName) return monthName;
  if (year !== undefined && day !== undefined) return `Day ${day}, ${year}`;
  if (year !== undefined) return String(year);
  if (day !== undefined) return `Day ${day}`;
  return null;
}

/** Normalize a user-typed website. Blank returns ''. Invalid returns null. */
export function normalizeWebsiteInput(raw: string): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '';
  return safeUrlLoose(trimmed) || null;
}

function sanitizeHttpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return safeUrl(trimmed) || undefined;
}

/** Parse and sanitize a kind 0 content string or object. Deprecated fields are stripped. */
export function parseProfileMetadata(input: unknown): ProfileMetadata | null {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!isRecord(raw)) return null;

  const out: ProfileMetadata = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'displayName' || key === 'username') continue;

    if (key === 'name' || key === 'display_name') {
      if (typeof value === 'string') {
        const trimmed = value.trim().slice(0, MAX_NAME_LENGTH);
        if (trimmed) out[key] = trimmed;
      }
      continue;
    }

    if (key === 'about') {
      if (typeof value === 'string') {
        const clean = value.slice(0, MAX_ABOUT_LENGTH);
        if (clean) out.about = clean;
      }
      continue;
    }

    if (key === 'picture' || key === 'banner' || key === 'website') {
      const url = sanitizeHttpUrl(value);
      if (url) out[key] = url;
      continue;
    }

    if (key === 'bot') {
      if (typeof value === 'boolean') out.bot = value;
      continue;
    }

    if (key === 'birthday') {
      const result = sanitizeBirthday(value);
      if (result.ok && result.birthday) out.birthday = result.birthday;
      continue;
    }

    if (key === 'nip05' || key === 'lud06' || key === 'lud16' || key === 'bch_address' || key === 'cashaddr') {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed) out[key] = trimmed;
      }
      continue;
    }

    // Unknown / vendor fields are preserved for lossless profile round-trips.
    out[key] = value;
  }
  return out;
}

/** Validate a raw NIP-24 profile. Rejects malformed fields and deprecated keys. */
export function validateProfileMetadata(input: unknown): boolean {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return false;
    }
  }
  if (!isRecord(raw)) return false;
  if ('displayName' in raw || 'username' in raw) return false;
  if ('name' in raw) {
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.trim().length > MAX_NAME_LENGTH) return false;
  }
  if ('display_name' in raw) {
    if (typeof raw.display_name !== 'string'
      || !raw.display_name.trim()
      || raw.display_name.trim().length > MAX_NAME_LENGTH) return false;
  }
  if ('about' in raw && typeof raw.about !== 'string') return false;
  for (const key of ['picture', 'banner', 'website'] as const) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (typeof value !== 'string') return false;
    if (value.trim() && !safeUrl(value)) return false;
  }
  if ('bot' in raw && typeof raw.bot !== 'boolean') return false;
  if ('birthday' in raw && !validateBirthday(raw.birthday)) return false;
  return true;
}

/**
 * Merge a freshly fetched kind 0 record into the cached local user profile.
 *
 * - Relay values fill local blanks; local non-empty values win.
 * - Legacy caches where `name` was populated with `display_name` are migrated
 *   back to the relay's distinct short name.
 * - `name` is never synthesized from `display_name`.
 * - `birthday: null` is kept as a clear marker and blocks older relay values.
 * - Unknown cached fields are preserved.
 */
export function mergeHydratedProfile(
  relayProfile: unknown,
  cachedProfile: unknown,
): HydratedProfileCache {
  const relay = parseProfileMetadata(relayProfile);
  if (!relay) return {};

  const relayFields: HydratedProfileCache = {};
  if (relay.name) relayFields.name = relay.name;
  if (relay.display_name) relayFields.display_name = relay.display_name;
  if (relay.picture) relayFields.picture = relay.picture;
  if (relay.about) relayFields.about = relay.about;
  if (relay.banner) relayFields.banner = relay.banner;
  if (relay.nip05) relayFields.nip05 = relay.nip05;
  if (relay.lud16) relayFields.lud16 = relay.lud16;
  if (relay.website) relayFields.website = relay.website;
  if (typeof relay.bot === 'boolean') relayFields.bot = relay.bot;
  if (relay.birthday) relayFields.birthday = relay.birthday;
  const relayAddress = relay.bch_address || relay.cashaddr;
  if (typeof relayAddress === 'string') relayFields.bchAddress = relayAddress;
  if (Object.keys(relayFields).length === 0) return {};

  let rawCached: Record<string, unknown> | null = null;
  if (typeof cachedProfile === 'string') {
    try {
      const parsed = JSON.parse(cachedProfile) as unknown;
      if (isRecord(parsed)) rawCached = parsed;
    } catch {
      rawCached = null;
    }
  } else if (isRecord(cachedProfile)) {
    rawCached = cachedProfile;
  }

  const sanitizedCached = rawCached ? (parseProfileMetadata(rawCached) ?? {}) : {};
  const cachedFields: HydratedProfileCache = { ...sanitizedCached };
  if (
    rawCached
    && Object.prototype.hasOwnProperty.call(rawCached, 'birthday')
    && rawCached.birthday === null
  ) {
    cachedFields.birthday = null;
  }
  if (!cachedFields.bchAddress) {
    const cachedAddress = sanitizedCached.bch_address || sanitizedCached.cashaddr;
    if (typeof cachedAddress === 'string') cachedFields.bchAddress = cachedAddress;
  }

  const updated: HydratedProfileCache = { ...relayFields, ...cachedFields };
  const stringFields = [
    'display_name', 'picture', 'about', 'banner', 'nip05', 'lud16', 'bchAddress', 'website',
  ] as const;
  for (const key of stringFields) {
    const localValue = updated[key];
    const relayValue = relayFields[key];
    if (
      (typeof localValue !== 'string' || localValue.trim() === '')
      && typeof relayValue === 'string' && relayValue.trim() !== ''
    ) {
      updated[key] = relayValue;
    }
  }

  // Optional deletable fields are relay-authoritative: if the fresh relay
  // profile omits them, do not restore an older cached value.
  for (const key of ['website', 'banner'] as const) {
    const relayValue = relayFields[key];
    if (typeof relayValue === 'string' && relayValue.trim() !== '') {
      updated[key] = relayValue;
    } else {
      delete updated[key];
    }
  }

  const cachedName = typeof cachedFields.name === 'string' ? cachedFields.name.trim() : '';
  const cachedDisplay = typeof cachedFields.display_name === 'string' ? cachedFields.display_name.trim() : '';
  const relayName = typeof relayFields.name === 'string' ? relayFields.name.trim() : '';
  const relayDisplay = typeof relayFields.display_name === 'string' ? relayFields.display_name.trim() : '';
  const cachedNameWasDisplay = !!cachedName && (
    (!!cachedDisplay && cachedName === cachedDisplay)
    || (!!relayDisplay && cachedName === relayDisplay)
  );
  if (cachedNameWasDisplay && relayName && relayName !== relayDisplay) {
    updated.name = relayName;
  } else if ((typeof updated.name !== 'string' || updated.name.trim() === '') && relayName) {
    // Only ever fill `name` from the relay's own name field, never display_name.
    updated.name = relayName;
  }

  if (updated.bot === undefined && relayFields.bot !== undefined) updated.bot = relayFields.bot;
  if (updated.birthday === undefined && relayFields.birthday !== undefined) {
    updated.birthday = relayFields.birthday;
  }

  return updated;
}

function setOptionalString(
  out: ProfileMetadata,
  key: 'display_name' | 'name' | 'about' | 'nip05' | 'lud06' | 'lud16' | 'bch_address' | 'cashaddr',
  value: string | undefined,
  maxLength?: number,
): void {
  if (value === undefined) return;
  let clean = value.trim();
  if (maxLength !== undefined) clean = clean.slice(0, maxLength);
  if (!clean) {
    delete out[key];
    return;
  }
  out[key] = clean;
}

/**
 * Merge profile edits onto an existing kind 0 object.
 * Unknown fields are preserved; deprecated fields are stripped; invalid
 * explicit values throw instead of being silently written.
 */
export function buildProfileMetadata(existing: unknown, updates: ProfileMetadataPatch): ProfileMetadata {
  const base = parseProfileMetadata(existing) ?? {};
  const out: ProfileMetadata = { ...base };
  // Never re-publish the internal cache timestamps from useNostrQuery.
  delete out._ts;
  delete out._savedAt;

  setOptionalString(out, 'name', updates.name, MAX_NAME_LENGTH);
  setOptionalString(out, 'display_name', updates.display_name, MAX_NAME_LENGTH);
  if (updates.about !== undefined) {
    const clean = updates.about.slice(0, MAX_ABOUT_LENGTH);
    if (clean) out.about = clean;
    else delete out.about;
  }
  setOptionalString(out, 'nip05', updates.nip05);
  setOptionalString(out, 'lud06', updates.lud06);
  setOptionalString(out, 'lud16', updates.lud16);
  setOptionalString(out, 'bch_address', updates.bch_address);
  setOptionalString(out, 'cashaddr', updates.cashaddr);

  for (const key of ['picture', 'banner'] as const) {
    const value = updates[key];
    if (value === undefined) continue;
    const trimmed = value.trim();
    if (!trimmed) {
      delete out[key];
      continue;
    }
    const safe = safeUrl(trimmed);
    if (!safe) throw new Error(`Invalid profile ${key} URL`);
    out[key] = safe;
  }

  if (updates.website !== undefined) {
    const normalized = normalizeWebsiteInput(updates.website);
    if (normalized === null) throw new Error('Invalid profile website URL');
    if (normalized) out.website = normalized;
    else delete out.website;
  }

  if (updates.bot !== undefined) {
    if (typeof updates.bot !== 'boolean') throw new Error('Invalid profile bot flag');
    if (updates.bot) out.bot = true;
    else delete out.bot;
  }

  if (updates.birthday !== undefined) {
    if (updates.birthday === null) {
      delete out.birthday;
    } else {
      const result = sanitizeBirthday(updates.birthday);
      if (!result.ok || !result.birthday) throw new Error('Invalid profile birthday');
      out.birthday = result.birthday;
    }
  }

  return out;
}

export function isBotProfile(profile: { bot?: unknown } | null | undefined): boolean {
  return profile?.bot === true;
}
