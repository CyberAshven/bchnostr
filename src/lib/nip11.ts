// NIP-11 Relay Information Document.
//
// Relays serve this JSON over the same URI as their WebSocket endpoint when
// the request sends `Accept: application/nostr+json`. Clients must ignore
// unknown fields and must not require any field to be present.

export interface RelayInfoLimitation {
  max_message_length?: number;
  max_subscriptions?: number;
  max_filters?: number;
  max_limit?: number;
  max_subid_length?: number;
  min_prefix?: number;
  max_event_tags?: number;
  max_content_length?: number;
  min_pow_difficulty?: number;
  auth_required?: boolean;
  payment_required?: boolean;
  restricted_writes?: boolean;
  created_at_lower_limit?: number;
  created_at_upper_limit?: number;
  default_limit?: number;
}

export interface RelayInfoFee {
  amount?: number;
  unit?: string;
  period?: number;
  kinds?: number[];
}

export interface RelayInfo {
  name?: string;
  description?: string;
  banner?: string;
  icon?: string;
  pubkey?: string;
  self?: string;
  contact?: string;
  supported_nips?: number[];
  software?: string;
  version?: string;
  terms_of_service?: string;
  limitation?: RelayInfoLimitation;
  payments_url?: string;
  fees?: Record<string, RelayInfoFee[]>;
  [key: string]: unknown;
}

export type RelayInfoFetch = (input: string, init?: RequestInit) => Promise<Response>;

const relayInfoCache = new Map<string, Promise<RelayInfo>>();

/**
 * Convert a Nostr WebSocket relay URL to the HTTP(S) URL serving NIP-11.
 * Path, query and credentials-free components are preserved.
 */
export function relayInfoHttpUrl(relayUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(relayUrl.trim());
  } catch {
    throw new Error('Invalid relay URL');
  }
  if (parsed.protocol === 'wss:') parsed.protocol = 'https:';
  else if (parsed.protocol === 'ws:') parsed.protocol = 'http:';
  else throw new Error('Relay URL must use ws:// or wss://');
  return parsed.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Validate and normalize the fields the client displays. Unknown fields stay intact. */
export function normalizeRelayInfo(value: unknown): RelayInfo {
  if (!isRecord(value)) throw new Error('Relay information is not a JSON object');
  const info: RelayInfo = { ...value };

  const supportedNips = value.supported_nips;
  if (Array.isArray(supportedNips)) {
    info.supported_nips = supportedNips.filter(
      (n): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0,
    );
  } else {
    delete info.supported_nips;
  }

  if (isRecord(value.limitation)) {
    const lim = value.limitation;
    const normalized: RelayInfoLimitation = {};
    for (const key of [
      'max_message_length', 'max_subscriptions', 'max_filters', 'max_limit',
      'max_subid_length', 'min_prefix', 'max_event_tags', 'max_content_length',
      'min_pow_difficulty', 'created_at_lower_limit', 'created_at_upper_limit',
      'default_limit',
    ] as const) {
      const n = finiteNumber(lim[key]);
      if (n !== undefined) normalized[key] = n;
    }
    for (const key of ['auth_required', 'payment_required', 'restricted_writes'] as const) {
      if (typeof lim[key] === 'boolean') normalized[key] = lim[key];
    }
    info.limitation = normalized;
  }

  return info;
}

export async function fetchRelayInfoWith(
  relayUrl: string,
  fetchImpl: RelayInfoFetch = fetch,
  timeoutMs = 8000,
): Promise<RelayInfo> {
  const httpUrl = relayInfoHttpUrl(relayUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(httpUrl, {
      headers: { Accept: 'application/nostr+json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Relay information request failed with HTTP ${response.status}`);
    }
    const body: unknown = await response.json();
    return normalizeRelayInfo(body);
  } finally {
    clearTimeout(timer);
  }
}

export function fetchRelayInfo(relayUrl: string, force = false): Promise<RelayInfo> {
  const key = relayUrl.trim();
  const cached = relayInfoCache.get(key);
  if (cached && !force) return cached;
  const request = fetchRelayInfoWith(key).catch((err) => {
    relayInfoCache.delete(key);
    throw err;
  });
  relayInfoCache.set(key, request);
  return request;
}

export function clearRelayInfoCache(): void {
  relayInfoCache.clear();
}
