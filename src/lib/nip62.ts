// NIP-62 Request to Vanish.

export const REQUEST_TO_VANISH_KIND = 62;
export const ALL_RELAYS = 'ALL_RELAYS';

export interface VanishTemplate {
  kind: typeof REQUEST_TO_VANISH_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

/**
 * Build a kind 62 event. Use `relays: [ALL_RELAYS]` for a global request,
 * otherwise specific relay URLs. At least one target is required.
 */
export function buildVanishTemplate(input: {
  relays: string[];
  reason?: string;
  createdAt?: number;
}): VanishTemplate {
  const targets = [...new Set(input.relays.map((r) => r.trim()).filter(Boolean))];
  if (targets.length === 0) throw new Error('A request to vanish needs at least one relay target');
  for (const target of targets) {
    if (target === ALL_RELAYS) continue;
    if (!/^wss?:\/\/[^\s]+$/i.test(target)) throw new Error(`Invalid relay URL: ${target}`);
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  return {
    kind: REQUEST_TO_VANISH_KIND,
    content: reason,
    tags: targets.map((relay) => ['relay', relay]),
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function isGlobalVanish(tags: readonly string[][] | undefined): boolean {
  if (!Array.isArray(tags)) return false;
  return tags.some((t) => Array.isArray(t) && t[0] === 'relay' && t[1] === ALL_RELAYS);
}

export function getVanishRelays(tags: readonly string[][] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  return tags
    .filter((t) => Array.isArray(t) && t[0] === 'relay' && typeof t[1] === 'string')
    .map((t) => t[1]);
}
