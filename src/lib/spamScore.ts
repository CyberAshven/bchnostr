// ══════════════════════════════════════════════════════════════════
//  Centralized spam scoring pipeline
//
//  Phase A of the spam-filtering overhaul (see the Ditto audit report).
//  Goal of THIS phase: a single choke point that every feed/thread calls,
//  with ZERO behavior change versus the scattered inline checks it
//  replaces. Later phases (cross-author coordination, optional Web of
//  Trust, user strictness settings) extend this pipeline internally
//  without having to touch the call sites again.
//
//  Design, adapted from Ditto's server-side `PipePolicy` pattern
//  (@nostrify/policies, MIT) but implemented CLIENT-SIDE, synchronous,
//  network-free, and reversible:
//    • a list of small pure "signals" run over an event,
//    • each contributes a reason + optionally forces a hard block,
//    • callers decide the ACTION (hide / collapse) from the verdict.
//
//  Ditto itself rejects at relay ingestion; we cannot (we're a browser
//  reading many relays), so we score for display and keep every decision
//  reversible — matching the app's existing "Show hidden" UX.
// ══════════════════════════════════════════════════════════════════

import type { Event } from 'nostr-tools';
import {
  isSpamContent,
  isSpamAccount,
  isSpamReply,
  isUnsolicitedPromo,
  type ReplySpamContext,
} from './bchFilter';
import { isBanned } from './communityFlag';
import { isCoordinatedSpam } from './coordinationDetector';

export interface SpamVerdict {
  /** True when the event should be kept out of discovery surfaces. */
  spam: boolean;
  /**
   * Hard block: the AUTHOR should disappear entirely (card + follow button),
   * not just this post — operator bans and hard scam-domain hits. Mirrors the
   * existing isBanned / isSpamAccount author-level hiding.
   */
  hardBlock: boolean;
  /** Human-readable signals that fired, for debugging / future "why hidden". */
  reasons: string[];
}

const CLEAN: SpamVerdict = { spam: false, hardBlock: false, reasons: [] };

/**
 * Context a caller can pass so the pipeline can make graph/age-aware
 * decisions. All fields optional — omitting them reproduces the current
 * content-only behavior exactly. (Reserved for Phases B–D; unused in A.)
 */
export interface SpamContext {
  /** Is the author muted by the current user? */
  muted?: boolean;
  /**
   * Is the author trusted — the viewer themselves, someone they follow, or
   * the operator? Trusted authors are exempt from the heuristic coordination
   * signal (never the hard author-level bans). Defaults to false.
   */
  trusted?: boolean;
}

/**
 * Score a feed-level event (a top-level post shown in a discovery feed).
 *
 * Parity contract for Phase A — this returns `spam: true` in exactly the
 * same cases the inline checks did:
 *   isMuted(pubkey) || isBanned(pubkey) || isSpamContent(content) || isSpamAccount(pubkey)
 * `hardBlock` captures the author-level hides (ban + spam account).
 */
export function scoreFeedEvent(event: Event, ctx: SpamContext = {}): SpamVerdict {
  const reasons: string[] = [];
  let hardBlock = false;

  if (ctx.muted) reasons.push('muted');

  if (isBanned(event.pubkey)) {
    reasons.push('operator-ban');
    hardBlock = true;
  }
  if (isSpamAccount(event.pubkey)) {
    reasons.push('spam-account');
    hardBlock = true;
  }
  if (isSpamContent(event.content)) {
    reasons.push('spam-content');
  }

  // Phase B: coordinated-campaign signal. Skipped for trusted authors (you /
  // your follows / the operator) so legitimate shared links or a popular
  // phrase among people you trust are never hidden. Heuristic → not a
  // hardBlock; the post is collapsed/hidden but reversible, never the author.
  if (!ctx.trusted && isCoordinatedSpam(event)) {
    reasons.push('coordinated');
  }

  // Unsolicited commercial promo (lone account hawking a paid product/link).
  // Also trusted-exempt and soft (reversible) — never a hard author block,
  // since a legitimate BCH seller can share the same shape.
  if (!ctx.trusted && isUnsolicitedPromo(event.content)) {
    reasons.push('promo');
  }

  const spam = reasons.length > 0;
  if (!spam) return CLEAN;
  return { spam, hardBlock, reasons };
}

/**
 * Convenience predicate matching the exact inline feed filter that pages
 * used before centralization:
 *   if (isMuted(e.pubkey)) return false;
 *   if (isBanned(e.pubkey)) return false;
 *   if (isSpamContent(e.content)) return false;
 *   if (isSpamAccount(e.pubkey)) return false;
 *
 * Pass the caller's own `isMuted(pubkey)` result as `muted` so mute state
 * (which lives in React context) stays the source of truth. Optionally pass
 * `trusted` (own post / followed author / operator) to exempt the event from
 * heuristic coordination scoring — hard author bans still apply.
 */
export function shouldHideFeedEvent(event: Event, muted: boolean, trusted = false): boolean {
  return scoreFeedEvent(event, { muted, trusted }).spam;
}

/**
 * Score a reply / comment in a thread. Thin wrapper over the existing
 * reply-spam heuristic so NotePage shares one code path with the feeds.
 * Behavior is identical to calling isSpamReply directly.
 */
export function scoreReply(content: string, ctx: ReplySpamContext = {}): SpamVerdict {
  const spam = isSpamReply(content, ctx);
  return spam
    ? { spam: true, hardBlock: false, reasons: ['spam-reply'] }
    : CLEAN;
}
