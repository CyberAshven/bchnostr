// bChat compatibility helpers.
//
// bChat (bchat.cash / Selene Wallet) scopes its feed and reply subscriptions
// with the uppercase single-letter tag `t=BCHAT`. BCHNostr lowercases typed
// hashtags for NIP-12-style discovery, so add the uppercase tag as an alias
// when the author writes #BCHAT or replies to a bChat event.

export const BCHAT_TAG = 'BCHAT';

export function isBchatTagged(tags?: readonly (readonly string[])[] | null): boolean {
  if (!Array.isArray(tags)) return false;
  return tags.some((tag) =>
    Array.isArray(tag) && tag[0] === 't' && tag[1] === BCHAT_TAG);
}

export function contentHasBchatHashtag(content: string): boolean {
  if (typeof content !== 'string') return false;
  for (const match of content.matchAll(/#(\w{2,})/g)) {
    if (match[1].toLowerCase() === 'bchat') return true;
  }
  return false;
}

export function needsBchatCompatTag(
  content: string,
  parentTags?: readonly (readonly string[])[] | null,
): boolean {
  return isBchatTagged(parentTags) || contentHasBchatHashtag(content);
}

/** Append the bChat uppercase tag when needed. Returns true when added. */
export function addBchatCompatTag(
  tags: string[][],
  content: string,
  parentTags?: readonly (readonly string[])[] | null,
): boolean {
  if (isBchatTagged(tags) || !needsBchatCompatTag(content, parentTags)) return false;
  tags.push(['t', BCHAT_TAG]);
  return true;
}
