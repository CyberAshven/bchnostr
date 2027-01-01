import { getCachedProfile } from '../hooks/useNostrQuery';

// ── Blocked NIP-05 domains ───────────────────────────────────────
// Accounts with NIP-05 identifiers from these domains are hidden
// from feeds. These are known bot / spam farms that flood public
// relays with low-quality content tagged #bch.
//
// To add a new domain: just append it to this array.
const BLOCKED_NIP05_DOMAINS: string[] = [
  'poster.place',
];

// ── Hard-blocked scam link domains ───────────────────────────────
// Domains used exclusively by active scam campaigns (fake airdrops,
// "reward events", wallet-drainers). Unlike the softer content
// heuristics, a post linking to one of these is treated as spam on
// sight — AND the author is hidden from feeds entirely, so the card and
// its "Follow" button disappear, not just the text. These accounts are
// pure throwaways that rotate identities, so there is no legitimate use.
//
// To kill a new campaign domain: append it here (no protocol, no path).
const BLOCKED_LINK_DOMAINS: string[] = [
  'evmverse.cc',
  'evmnest.cc',
];

// Regex patterns for whole FAMILIES of throwaway scam domains that the same
// operator keeps rotating (evmverse.cc → evmnest.cc → evm???.cc …). Matched
// as a full host label so legitimate domains that merely contain the
// fragment are unaffected. Each pattern matches the registrable host only.
const BLOCKED_DOMAIN_PATTERNS: RegExp[] = [
  // The "evm*" airdrop/drainer family (evmverse, evmnest, evmrush, …).
  /(^|[^a-z0-9.-])([a-z0-9-]+\.)*evm[a-z0-9-]*\.(cc|xyz|top|io|app|site|click|online)(?![a-z0-9.-])/i,
];

/**
 * Does this text link to a hard-blocked scam domain? Matches the domain
 * as a whole label or subdomain (e.g. "one.evmverse.cc") but not as a
 * coincidental substring of an unrelated host. Also matches known rotating
 * scam-domain families via BLOCKED_DOMAIN_PATTERNS.
 */
export function containsBlockedDomain(text: string | undefined | null): boolean {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase();
  const exact = BLOCKED_LINK_DOMAINS.some(domain => {
    // Match "://domain", "://sub.domain", "www.domain", or a bare "domain"
    // bounded by a non-domain character (space, slash, start/end).
    const d = domain.replace(/[.]/g, '\\.');
    return new RegExp(`(^|[^a-z0-9.-])([a-z0-9-]+\\.)*${d}(?![a-z0-9.-])`, 'i').test(lower);
  });
  if (exact) return true;
  return BLOCKED_DOMAIN_PATTERNS.some(re => re.test(lower));
}

/** Check if a NIP-05 identifier belongs to a blocked domain */
export function isBlockedNip05(nip05: string | undefined | null): boolean {
  if (!nip05 || typeof nip05 !== 'string') return false;
  const lower = nip05.toLowerCase();
  const domain = lower.split('@')[1];
  if (!domain) return false;
  return BLOCKED_NIP05_DOMAINS.some(blocked => domain === blocked || domain.endsWith('.' + blocked));
}

/**
 * Check if a pubkey belongs to a known spam/bot account based on their
 * cached profile. Uses the in-memory profile cache — zero network cost.
 * Returns false if the profile isn't cached yet (benefit of the doubt).
 */
export function isSpamAccount(pubkey: string): boolean {
  const profile = getCachedProfile(pubkey);
  if (!profile) return false;
  if (isBlockedNip05(profile.nip05)) return true;
  // Hide accounts whose profile itself advertises a blocked scam domain
  // (bio / website / lud16), so the author card + Follow button vanish.
  if (containsBlockedDomain(profile.about)) return true;
  if (containsBlockedDomain(profile.website)) return true;
  if (containsBlockedDomain(profile.nip05)) return true;
  return false;
}

// BCH content detection — only show posts relevant to Bitcoin Cash
const BCH_KEYWORDS = [
  'bitcoin cash', 'bitcoincash', 'bch', 'bitcoin-cash',
  'cashtokens', 'cashtoken', 'cashscript',
  'electron cash', 'electroncash',
  'flipstarter', 'cashfusion', 'cashshuffle',
  'bchnostr', 'bch nostr',
  'satoshi', 'p2p cash', 'p2p electronic cash',
  'bchn', 'bchd', 'bitcoin abc',
  'smartbch', 'chipnet',
  'bitcoincash:', // cashaddr
  'simpleledger:', // SLP
];

const BCH_HASHTAGS = [
  'bch', 'bitcoincash', 'bitcoin-cash', 'cashtokens',
  'bchnostr', 'cashfusion', 'electroncash', 'flipstarter',
  'smartbch', 'cashscript', 'bitcoincashnode',
];

export function isBCHContent(content: string, tags?: string[][]): boolean {
  const lower = content.toLowerCase();

  // Check content for BCH keywords
  for (const kw of BCH_KEYWORDS) {
    if (lower.includes(kw)) return true;
  }

  // Check hashtag tags
  if (tags) {
    for (const tag of tags) {
      if (tag[0] === 't' && BCH_HASHTAGS.includes(tag[1]?.toLowerCase())) {
        return true;
      }
    }
  }

  // Check for BCH address patterns
  if (/bitcoincash:q[a-z0-9]{41}/i.test(content)) return true;
  if (/\bq[a-z0-9]{41}\b/.test(content)) return true; // cashaddr without prefix

  return false;
}

// ── Unicode homoglyph normalization ───────────────────────────────
// Spammers dodge keyword filters by swapping Latin letters for visually
// identical characters from other alphabets — e.g. the Greek upsilon "Υ"
// for "Y" in "OnlΥ fOr eArlΥ birds", or Cyrillic "а/о/е/с/р" for Latin
// "a/o/e/c/p". We fold the most common confusables back to ASCII before
// running any pattern match so these tricks don't get a free pass.
//
// This is intentionally conservative: it only maps characters that look
// like Latin letters, so legitimate non-English BCH posts are unaffected
// (their words simply don't match the English spam patterns anyway).
const HOMOGLYPH_MAP: Record<string, string> = {
  // Greek
  'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I', 'Κ': 'K',
  'Μ': 'M', 'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X',
  'α': 'a', 'ο': 'o', 'ρ': 'p', 'υ': 'u', 'ν': 'v', 'κ': 'k',
  // Cyrillic
  'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O',
  'Р': 'P', 'С': 'C', 'Т': 'T', 'Х': 'X', 'У': 'Y', 'І': 'I', 'Ј': 'J',
  'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o',
  'р': 'p', 'с': 'c', 'т': 't', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j',
  // Fullwidth Latin (e.g. ＣＬＩＣＫ)
  'Ａ': 'A', 'Ｃ': 'C', 'Ｅ': 'E', 'Ｉ': 'I', 'Ｋ': 'K', 'Ｌ': 'L',
  'Ｏ': 'O', 'Ｒ': 'R', 'Ｔ': 'T', 'Ｙ': 'Y',
};

/**
 * Fold common look-alike (homoglyph) characters back to ASCII so that
 * obfuscated spam like "OnlΥ fOr eArlΥ birds" matches the same patterns
 * as "only for early birds". Leaves normal text untouched.
 */
export function normalizeConfusables(text: string): string {
  let out = '';
  for (const ch of text) {
    out += HOMOGLYPH_MAP[ch] ?? ch;
  }
  // Also strip zero-width characters spammers use to break up keywords.
  return out.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
}

// ── Spam filter ───────────────────────────────────────────────────
// Patterns are checked against lowercased content.
// Keep patterns specific enough to avoid false positives on
// legitimate BCH discussion (e.g. "invest in BCH" should NOT be blocked).

const SPAM_PATTERNS: RegExp[] = [
  // ── Referral-link airdrop/reward scams (the evmverse.cc wave) ──
  // These are the exact signatures of the comment-spam campaigns:
  // reward "events", eligibility checks, "early birds", per-wallet
  // claim caps, and token "distributions", almost always paired with a
  // tracking ?ref= link.
  /reward\s*event/i,
  /early\s*[-\s]?bird(s)?\s*(reward|event|eth|bonus|airdrop|offer)/i,
  /check\s*(your\s*)?eligibility/i,
  /claim\s*(your\s*)?(reward|eligib|spot|allocation)/i,
  /\d+\s*claim\s*per\s*wallet/i,
  /(max|maximum|only)\s*\d+\s*(claim|mint)\s*per\s*wallet/i,
  /token\s*(distribution|airdrop|giveaway|claim|event)/i,
  /(ether|eth|evm|erc[\s-]?20|bnb|solana|sol|usdt)\s*(token|reward|airdrop|distribution|event|drop)/i,
  /\b(ai|eth|btc|crypto)\s*(eth\s*)?(drop|airdrop)\b/i,     // "AI ETH Drop", "crypto airdrop"
  /wallet\s*qualifies/i,                                    // "your wallet qualifies"
  /found\s+\w+\s+in\s+your\s+spot/i,
  /special\s*(ether|eth|token|crypto|coin)\s*(distribution|reward|drop|event)/i,
  /\bevm(verse|nest|rush|hub|pad|labs?)?\b/i,               // evm* scam-domain family
  /don'?t\s*(wait|miss)\s*(too\s*long|out|your\s*reward|this)/i,
  /max\s*clicks?/i,                                         // "Max Clicks!" urgency bait

  // ── Scam / financial fraud ────────────────────────────────────
  /t\.me\//i,                               // Telegram links
  /join.*telegram/i,
  /whatsapp.*group/i,
  /free\s*airdrop/i,
  /airdrop.*claim/i,
  /claim.*airdrop/i,
  /send\s*\d+.*get\s*\d+\s*back/i,          // send X get Y back
  /send\s*\d+.*receive\s*\d+/i,
  /double\s*your\s*(money|crypto|bitcoin|btc|eth)/i,
  /multiply\s*your\s*(money|crypto|coins)/i,
  /guaranteed\s*(profit|returns|income|earnings)/i,
  /\d+%\s*(daily|weekly|monthly)\s*(profit|return|roi|interest)/i,
  /passive\s*income\s*of\s*\d+/i,
  /earn\s*\d+\s*(btc|eth|usdt|usd)\s*(daily|weekly|per day)/i,
  /risk[\s-]free\s*investment/i,
  /ponzi/i,
  /pyramid\s*scheme/i,

  // ── Phishing / credential theft ───────────────────────────────
  /click.*link.*bio/i,
  /link\s*in\s*(my\s*)?bio/i,
  /verify.*wallet/i,
  /connect.*wallet.*now/i,
  /wallet.*compromised/i,
  /seed\s*phrase/i,                          // asking for seed phrases
  /private\s*key.*send/i,
  /synchroni[sz]e.*wallet/i,
  /validate.*wallet/i,

  // ── Shilling / pump schemes ───────────────────────────────────
  /buy\s*(now|fast|quick|immediately)\s*(before|or miss)/i,
  /next\s*(100x|1000x|10x|moon|gem)/i,
  /\d+x\s*(guaranteed|profit|return)/i,
  /pumping\s*(soon|hard|now)/i,
  /get\s*(in\s*)?(now|early|quick)\s*(before|or)/i,
  /going\s*to\s*the\s*moon/i,               // "going to the moon" pump talk
  /ape\s*(in|into)\s*now/i,
  /last\s*chance\s*to\s*buy/i,
  /dont\s*miss\s*out/i,

  // ── Self-promotion / follow spam ─────────────────────────────
  /follow\s*(me|us)\s*(back|for|and)/i,
  /follow\s*for\s*follow/i,
  /f4f\b/i,
  /l4l\b/i,                                  // like for like
  /sub4sub/i,
  /i\s*follow\s*back/i,
  /mutual\s*follow/i,

  // ── Adult / explicit content ──────────────────────────────────
  /onlyfans\.com/i,
  /only\s*fans/i,
  /xxx\b/i,
  /nude(s)?\b/i,
  /\bporn\b/i,
  /sex\s*(tape|video|content|chat)/i,
  /escort\s*service/i,
  /\bnsfw\b.*link/i,

  // ── Generic spam signals ──────────────────────────────────────
  /\binvest\s+now\b/i,                       // "invest now" (not "invest in BCH")
  /limited\s*time\s*offer/i,
  /act\s*now\s*(or|before)/i,
  /\b(winner|won|prize)\b.*\bclaim\b/i,      // lottery scams
  /you\s*have\s*been\s*selected/i,
  /congratulations.*won/i,
  /make\s*money\s*(online|fast|from home)/i,
  /work\s*from\s*home.*earn/i,
  /\$\d+\s*(per|a)\s*(day|hour|week)\s*(from home|online|guaranteed)/i,
];

// ── Bot / automated behavior patterns ─────────────────────────────
// These catch common bot signatures that aren't necessarily scams
// but are clearly automated, low-quality, or engagement-farming content.

const BOT_PATTERNS: RegExp[] = [
  // ── Generic AI-generated filler ────────────────────────────────
  /not\s*financial\s*advice\s*but/i,

  // ── Bot signature patterns (full-match only — must be the entire post) ──
  // These only trigger when the ENTIRE post is just these phrases
  /^(great|nice|good|amazing|awesome|excellent|wonderful)\s*(post|content|share|thread|article|work|one)\s*[!.\u{1F44D}\u{1F525}\u{1F4AF}]*$/iu,
  /^(thanks?\s*for\s*sharing|well\s*said|so\s*true)\s*[!.\u{1F44D}\u{1F525}\u{1F4AF}]*$/iu,
  /^interesting\s*[!.]*$/i,

  // ── Crypto airdrop / engagement bots ───────────────────────────
  /retweet.*\bwin\b/i,
  /like.*repost.*\bwin\b/i,
  /tag\s*\d+\s*friends/i,
  /drop\s*your\s*(wallet|address)/i,
  /giveaway.*follow/i,
  /follow.*giveaway/i,
];

// Structural signals — things that look spammy regardless of content
// e.g. posts that are almost entirely hashtags or emojis

/** Returns true if the post looks like spam and should be hidden from the feed */
export function isSpamContent(rawContent: string): boolean {
  // Fold homoglyphs first so obfuscated spam ("OnlΥ fOr eArlΥ birds")
  // is matched the same as its plain-ASCII equivalent.
  const content = normalizeConfusables(rawContent);

  // Hard-blocked scam domains — zero tolerance, no other signal needed.
  if (containsBlockedDomain(content)) return true;

  // Check regex patterns
  for (const pattern of SPAM_PATTERNS) {
    if (pattern.test(content)) return true;
  }

  // Check bot patterns
  const trimmed = content.trim();
  for (const pattern of BOT_PATTERNS) {
    if (pattern.test(trimmed)) return true;
  }

  // ── Combined heuristic: tracking-referral link + promo bait ──────
  // No single weak signal blocks a post (to protect legitimate links),
  // but a referral/affiliate tracking link combined with hype/urgency
  // language is the fingerprint of the airdrop comment-spam wave.
  const hasRefLink = /https?:\/\/[^\s]*[?&]ref=/i.test(content);
  if (hasRefLink) {
    const promoBait = /(reward|eligib|claim|airdrop|bonus|early|spot|distribution|don'?t\s*wait|limited|free|eth|token|wallet)/i;
    if (promoBait.test(content)) return true;
  }

  // Too many hashtags (more than 15) — hashtag stuffing
  // NOTE: Campaign participation posts commonly use 7-10 hashtags
  // (e.g. #bch #bitcoincash #activity #campaign #community #bchnostr etc.)
  // A threshold of 6 was silently filtering out legitimate campaign entries.
  const hashtagCount = (content.match(/#\w+/g) || []).length;
  if (hashtagCount > 15) return true;

  // Post is almost entirely emojis (>70% of non-space chars are emoji)
  // Catches posts like "🚀🚀🚀💰💰💎💎🔥🔥" with no real content
  const noSpaces = content.replace(/\s/g, '');
  if (noSpaces.length > 10) {
    const emojiMatches = noSpaces.match(
      /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}]/gu
    ) || [];
    if (emojiMatches.length / noSpaces.length > 0.7) return true;
  }

  // Extremely short content that is literally just "gm" or "gn" with nothing else
  // (common bot spam pattern — real users usually add something)
  const lowerTrimmed = trimmed.toLowerCase().replace(/[^a-z\s]/g, '').trim();
  if (lowerTrimmed === 'gm' || lowerTrimmed === 'gn') return true;

  return false;
}

/**
 * Detect potential bot-like posting patterns from a batch of events.
 * Returns the number of "bot signals" detected. Higher = more suspicious.
 * This is used for display purposes only — NOT for blocking.
 */
export function detectBotSignals(events: { content: string; created_at: number }[]): number {
  if (events.length < 3) return 0;
  let signals = 0;

  // 1. Duplicate/near-duplicate content — bots repost the same thing
  const contentSet = new Set<string>();
  let duplicates = 0;
  for (const e of events) {
    const normalized = e.content.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200);
    if (contentSet.has(normalized)) duplicates++;
    contentSet.add(normalized);
  }
  if (duplicates > events.length * 0.3) signals += 2;
  if (duplicates > events.length * 0.5) signals += 3;

  // 2. Suspiciously regular posting intervals (bots post on schedule)
  if (events.length >= 5) {
    const sorted = [...events].sort((a, b) => a.created_at - b.created_at);
    const gaps: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      gaps.push(sorted[i].created_at - sorted[i - 1].created_at);
    }
    const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const variance = gaps.reduce((a, g) => a + Math.pow(g - avgGap, 2), 0) / gaps.length;
    const stdDev = Math.sqrt(variance);
    // If std deviation is less than 10% of mean, intervals are suspiciously regular
    if (avgGap > 0 && stdDev / avgGap < 0.1 && events.length >= 10) signals += 3;
  }

  // 3. All posts are very short (< 50 chars) — filler content
  const shortPosts = events.filter(e => e.content.trim().length < 50);
  if (shortPosts.length > events.length * 0.8) signals += 1;

  return signals;
}

// ── Reply / comment spam scoring ──────────────────────────────────
// Comment threads attract a different flavour of spam than feeds: an
// off-topic link drop from a throwaway account. We score a handful of
// contextual signals and only hide a reply when the evidence is strong,
// so genuine newcomers asking a real question are never silenced.

export interface ReplySpamContext {
  /** Does the reply come from an account with no cached profile / display name? */
  hasProfile?: boolean;
  /** Is the author brand new (first seen < ~2 days ago)? */
  isNewAccount?: boolean;
  /** Is this reply from someone the viewer follows? (never spam) */
  isFollowed?: boolean;
  /** Is this the viewer's own reply? (never spam) */
  isOwn?: boolean;
}

/** Links to non-Bitcoin-Cash crypto ecosystems — a red flag on a BCH platform. */
const OFFCHAIN_CRYPTO_LINK = /https?:\/\/[^\s]*(evmverse|eth|erc20|airdrop|claim|reward|mint|token)[^\s]*/i;

/**
 * Decide whether a reply/comment should be collapsed as likely spam.
 *
 * Usability-first: this NEVER returns true for the viewer's own replies
 * or replies from accounts they follow, and collapsed replies are only
 * hidden behind a toggle — never deleted. A reply is flagged when either:
 *   • its content matches the hardened spam detector, OR
 *   • it carries an off-topic (non-BCH) crypto/airdrop link AND shows at
 *     least one throwaway-account signal (no profile or brand-new).
 */
export function isSpamReply(content: string, ctx: ReplySpamContext = {}): boolean {
  if (ctx.isOwn || ctx.isFollowed) return false;

  // Strong, content-based signal — reuse the hardened feed detector.
  if (isSpamContent(content)) return true;

  const normalized = normalizeConfusables(content);

  // Contextual signal: an off-topic crypto link from a throwaway account.
  const hasOffchainLink = OFFCHAIN_CRYPTO_LINK.test(normalized);
  const throwaway = ctx.hasProfile === false || ctx.isNewAccount === true;
  if (hasOffchainLink && throwaway) return true;

  return false;
}

// ── Unsolicited commercial-promo heuristic ───────────────────────
// Targets the "lone account hawking a paid product/link" spam that the
// airdrop patterns miss — e.g. "Ready-made trading bot for sale: <link>".
// This is intentionally a SOFT, reversible signal (the pipeline collapses
// the post behind a reveal, never hard-blocks the author), because the
// same shape can be a legitimate BCH seller. It only fires on the
// COMBINATION of (a) an external commercial/storefront link AND (b) clear
// solicitation/sales wording — never either alone.

// Commercial storefront / digital-goods hosts frequently used to sell
// bot scripts, "signals", courses, etc. Presence alone is NOT spam — it
// must co-occur with solicitation wording below.
const COMMERCIAL_LINK_RE =
  /https?:\/\/[^\s]*(payhip\.com|gumroad\.com|sellix\.io|lemonsqueezy\.com|ko-?fi\.com|buymeacoffee\.com|patreon\.com|whop\.com|t\.me\/|telegram\.me\/|discord\.gg\/)/i;

// Sales / solicitation phrasing. Kept specific to "I'm offering you a thing"
// language so ordinary posts that merely contain a link don't match.
const SOLICITATION_RE =
  /(for\s*sale|ready[\s-]?made|available\s*(for|now|here)|dm\s*(me|to)\s*(buy|order|purchase)|pre[\s-]?order|\bbuy\s*(now|here|it)\b|get\s*your\s*(own|copy)|limited\s*(stock|slots|spots)|selling\s+\w+|price[:\s]*\d|\d+\s*sats\b|for\s*\d+\s*(sats|usd|\$))/i;

// Off-topic-for-BCH commercial pitch: selling BTC/ETH tooling on a BCH
// platform is a mild extra signal (handled in combination, below).
const OTHER_CHAIN_PRODUCT_RE = /\b(btc|bitcoin\s*core|eth|ethereum|solana|bnb)\b.*\b(bot|signals?|trading|miner|course)\b/i;

/**
 * Soft signal: does this read as an unsolicited commercial advertisement?
 * True only when an external commercial/storefront link co-occurs with
 * solicitation wording (or an off-topic paid-product pitch). Callers should
 * treat this as a reversible collapse, never a hard author block — and
 * should exempt trusted authors (own posts / follows / operator).
 */
export function isUnsolicitedPromo(rawContent: string): boolean {
  const content = normalizeConfusables(rawContent || '');
  const hasCommercialLink = COMMERCIAL_LINK_RE.test(content);
  if (!hasCommercialLink) return false;
  // Require a second signal alongside the link so a bare legitimate
  // storefront share (e.g. "love this creator: patreon.com/x") isn't caught.
  return SOLICITATION_RE.test(content) || OTHER_CHAIN_PRODUCT_RE.test(content);
}

