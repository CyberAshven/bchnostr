// bChat compatibility helpers.
//
// bChat (bchat.cash / Selene Wallet) scopes its feed and reply subscriptions
// with the uppercase single-letter tag `t=BCHAT`. BCHNostr lowercases typed
// hashtags for NIP-12-style discovery, so add the uppercase tag as an alias
// when the author writes #BCHAT or replies to a bChat event.

export const BCHAT_TAG = 'BCHAT';

export interface BchatProfileTagSource {
  name?: string;
  displayName?: string;
  picture?: string;
  bchAddress?: string;
}

function cleanBchatTagValue(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 0x20 || code === 0x7f ? ' ' : ch;
  }
  return out.trim().slice(0, max);
}

/** Add bChat's profile/cashaddr tags so posts, replies and reposts render and tip correctly. */
export function addBchatProfileTags(
  tags: string[][],
  profile: BchatProfileTagSource | null | undefined,
): void {
  if (!profile) return;
  const pushOnce = (name: string, value: string) => {
    if (!value) return;
    if (tags.some((tag) => tag[0] === name)) return;
    tags.push([name, value]);
  };
  const name = cleanBchatTagValue(profile.name, 200);
  const display = cleanBchatTagValue(profile.displayName, 200);
  pushOnce('name', name || display);
  pushOnce('handle', display || name);
  if (typeof profile.picture === 'string' && /^https?:\/\//i.test(profile.picture.trim())) {
    pushOnce('profilePic', cleanBchatTagValue(profile.picture, 2048));
  }
  const rawAddress = cleanBchatTagValue(profile.bchAddress, 128);
  const bare = rawAddress.replace(/^bitcoincash:/i, '');
  if (/^[qp][a-z0-9]{41}$/i.test(bare)) {
    pushOnce('cashaddr', `bitcoincash:${bare.toLowerCase()}`);
  }
}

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
