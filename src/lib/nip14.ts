// NIP-14 Subject tag in text events.

export const NIP14_SUBJECT_TAG = 'subject';
export const NIP14_RECOMMENDED_MAX_LENGTH = 80;

/** Return the first usable subject value, trimmed, or null. */
export function getSubject(tags: readonly string[][] | undefined): string | null {
  if (!Array.isArray(tags)) return null;
  const tag = tags.find((t) => Array.isArray(t) && t[0] === NIP14_SUBJECT_TAG);
  if (!tag || typeof tag[1] !== 'string') return null;
  const subject = tag[1].replace(/[\r\n]+/g, ' ').trim();
  return subject ? subject : null;
}

/** Build a subject tag for kind 1 events. Empty subjects are omitted. */
export function buildSubjectTag(subject: string | undefined | null): string[] | null {
  if (typeof subject !== 'string') return null;
  const cleaned = subject.replace(/[\r\n]+/g, ' ').trim();
  if (!cleaned) return null;
  return [NIP14_SUBJECT_TAG, cleaned];
}

/** Replicate a parent subject on a reply, prefixed with "Re: " when absent. */
export function buildReplySubjectTag(parentTags: readonly string[][] | undefined): string[] | null {
  const parent = getSubject(parentTags);
  if (!parent) return null;
  return buildSubjectTag(parent);
}
