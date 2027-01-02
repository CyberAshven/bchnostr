// NIP-30 Custom Emoji.

export const NIP30_EMOJI_TAG = 'emoji';
const SHORTCODE_RE = /^[A-Za-z0-9_-]+$/;

export interface CustomEmoji {
  name: string;
  url: string;
  emojiSetAddress?: string;
}

export type CustomEmojiPart =
  | { type: 'text'; text: string }
  | { type: 'emoji'; name: string; url: string };

function isSafeImageUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** Parse valid `emoji` tags. Later duplicate shortcodes do not replace the first. */
export function parseCustomEmojiTags(tags: readonly string[][] | undefined): Map<string, CustomEmoji> {
  const map = new Map<string, CustomEmoji>();
  if (!Array.isArray(tags)) return map;
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag[0] !== NIP30_EMOJI_TAG) continue;
    const name = typeof tag[1] === 'string' ? tag[1] : '';
    const url = typeof tag[2] === 'string' ? tag[2].trim() : '';
    if (!SHORTCODE_RE.test(name) || !isSafeImageUrl(url)) continue;
    if (map.has(name)) continue;
    const emoji: CustomEmoji = { name, url };
    const setAddress = typeof tag[3] === 'string' ? tag[3].trim() : '';
    if (/^30030:[0-9a-f]{64}:[^:\s]+$/i.test(setAddress)) emoji.emojiSetAddress = setAddress;
    map.set(name, emoji);
  }
  return map;
}

/** Build a NIP-30 emoji tag, or null for an invalid shortcode or URL. */
export function buildCustomEmojiTag(
  name: string,
  url: string,
  emojiSetAddress?: string,
): string[] | null {
  const cleanName = name.trim().replace(/^:|:$/g, '');
  const cleanUrl = url.trim();
  if (!SHORTCODE_RE.test(cleanName) || !isSafeImageUrl(cleanUrl)) return null;
  const tag = [NIP30_EMOJI_TAG, cleanName, cleanUrl];
  if (emojiSetAddress && /^30030:[0-9a-f]{64}:[^:\s]+$/i.test(emojiSetAddress)) {
    tag.push(emojiSetAddress);
  }
  return tag;
}

/**
 * Split text into plain and custom-emoji pieces. Unknown shortcodes stay as
 * literal text, so ordinary text such as `12:30:45` is untouched.
 */
export function splitCustomEmoji(text: string, tags: readonly string[][] | undefined): CustomEmojiPart[] {
  const emoji = parseCustomEmojiTags(tags);
  if (emoji.size === 0 || !text) return [{ type: 'text', text }];
  const parts: CustomEmojiPart[] = [];
  const re = /:([A-Za-z0-9_-]+):/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const found = emoji.get(match[1]);
    if (!found) continue;
    if (match.index > last) parts.push({ type: 'text', text: text.slice(last, match.index) });
    parts.push({ type: 'emoji', name: found.name, url: found.url });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) });
  return parts.length > 0 ? parts : [{ type: 'text', text }];
}
