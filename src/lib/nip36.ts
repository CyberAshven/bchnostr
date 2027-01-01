// NIP-36 Sensitive Content / Content Warning.

export const NIP36_CONTENT_WARNING_TAG = 'content-warning';

export interface ContentWarning {
  reason: string;
  labels: string[];
}

/** Read a content-warning tag. Returns null when the event is not marked sensitive. */
export function getContentWarning(tags: readonly string[][] | undefined): ContentWarning | null {
  if (!Array.isArray(tags)) return null;
  const tag = tags.find((t) => Array.isArray(t) && t[0] === NIP36_CONTENT_WARNING_TAG);
  if (!tag) return null;
  const reason = typeof tag[1] === 'string' && tag[1].trim()
    ? tag[1].trim().slice(0, 200)
    : 'Sensitive content';
  const labels: string[] = [];
  for (const t of tags) {
    if (!Array.isArray(t) || t[0] !== 'l' || t[2] !== NIP36_CONTENT_WARNING_TAG) continue;
    if (typeof t[1] === 'string' && t[1].trim()) labels.push(t[1].trim());
  }
  return { reason, labels };
}

export function isSensitiveContent(tags: readonly string[][] | undefined): boolean {
  return getContentWarning(tags) !== null;
}

/** Build the NIP-36 tag plus optional NIP-32 qualification labels. */
export function buildContentWarningTags(reason?: string | null, labels: string[] = []): string[][] {
  const clean = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
  const tags: string[][] = [clean ? [NIP36_CONTENT_WARNING_TAG, clean] : [NIP36_CONTENT_WARNING_TAG]];
  const cleanLabels = labels.map((l) => l.trim()).filter(Boolean);
  if (cleanLabels.length > 0) {
    tags.push(['L', NIP36_CONTENT_WARNING_TAG]);
    for (const label of cleanLabels) tags.push(['l', label, NIP36_CONTENT_WARNING_TAG]);
  }
  return tags;
}
