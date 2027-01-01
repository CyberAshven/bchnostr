// NIP-70 Protected Events.

export const PROTECTED_EVENT_TAG = '-';

export function buildProtectedTag(): string[] {
  return [PROTECTED_EVENT_TAG];
}

export function isProtectedEvent(tags: readonly string[][] | undefined): boolean {
  if (!Array.isArray(tags)) return false;
  return tags.some((t) => Array.isArray(t) && t[0] === PROTECTED_EVENT_TAG);
}
