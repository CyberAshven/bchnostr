// ── BCH Missions — framework-free data layer ──────────────────────────
//
// Build/parse/validate for the BCH Missions v0.1.0 protocol (see NIP.md).
// Pure functions only: no React, no window, no network. UI and hooks read and
// write the on-wire shape through here so it lives in exactly one place.
//
// Trust boundaries (NIP.md §18) are enforced by the parse/validate helpers:
// merchant-only events are only trusted from the campaign merchant pubkey, and
// a `d` tag is never a trust boundary. Authoritative data lives in `content`
// JSON; tags are for discovery/filtering/refs only.

import type { Event } from 'nostr-tools';

// ── Kinds (NIP.md) ────────────────────────────────────────────────────
export const CAMPAIGN_KIND = 38801;      // addressable, merchant
export const REVISION_KIND = 8808;       // regular, merchant (append-only history)
export const COMPLETION_KIND = 8809;     // regular, merchant
export const REFERRAL_KIND = 8800;       // regular, participant
export const CONVERSION_KIND = 8801;     // regular, merchant
export const CLAIM_KIND = 8802;          // regular, participant
export const PAYOUT_KIND = 8803;         // regular, merchant (immutable)
export const DISPUTE_KIND = 8804;        // regular
export const RESOLUTION_KIND = 8805;     // regular
export const REVERSAL_KIND = 8806;       // regular, merchant
export const RESERVATION_KIND = 8807;    // regular, merchant (advisory)

/** Relay-indexable discovery tag every Missions campaign carries. */
export const MISSIONS_TAG = 'bch-missions';
export const PROTOCOL_VERSION = '0.1.0';
export const DEFAULT_QUOTE_TTL_SEC = 300;

export type CampaignStatus = 'active' | 'paused' | 'completed';
export type VerifyMode = 'auto' | 'manual' | 'hybrid';
export type ConversionMode = 'auto' | 'manual';

export interface FiatAmount {
  currency: string; // ISO 4217, e.g. "USD"
  amount: string;   // decimal string, e.g. "10.00"
}

export interface PaymentTarget {
  address: string;         // merchant BCH cashaddr
  min_amount_sat: string;  // integer satoshi string
}

// ── Campaign snapshot (the fields reproduced in every 8808, NIP.md §1/§2) ──
export interface CampaignSnapshot {
  action: 'purchase';
  status: CampaignStatus;
  title: string;
  description: string;
  reward: FiatAmount;
  budget: FiatAmount;
  verify: VerifyMode;
  payment_target: PaymentTarget;
  rate_policy: { quote_ttl_sec: number };
  terms: string;
}

export interface Campaign extends CampaignSnapshot {
  // From the Nostr event
  eventId: string;
  merchantPubkey: string;
  dTag: string;
  createdAt: number;
  // Chain metadata (NIP.md §1)
  revision: number;
  latestRevisionId: string | null;
  expiration?: number;
}

export interface CampaignRevision {
  eventId: string;
  merchantPubkey: string;
  campaignDTag: string;
  createdAt: number;
  revision: number;
  prevRevisionId: string | null;
  changed: string[];
  note: string;
  snapshot: CampaignSnapshot;
}

export interface Referral {
  eventId: string;
  participantPubkey: string;
  campaignCoord: string; // "38801:<merchant>:<d>"
  merchantPubkey: string;
  code: string;
  createdAt: number;
}

export interface ConversionPayment {
  txid: string;
  output_index: number;
  amount_sat: string;
  address: string;
}

export interface Conversion {
  eventId: string;
  merchantPubkey: string;
  campaignCoord: string;
  referralEventId: string;
  referrerPubkey: string;
  code: string;
  mode: ConversionMode;
  merchantAuthorized: boolean;
  payment?: ConversionPayment; // present iff mode === 'auto'
  createdAt: number;
}

export interface RewardClaim {
  eventId: string;
  participantPubkey: string;
  campaignCoord: string;
  conversionEventId: string;
  merchantPubkey: string;
  rewardQuote: FiatAmount;
  campaignRevision: number;
  createdAt: number;
}

export interface Payout {
  eventId: string;
  merchantPubkey: string;
  campaignCoord: string;
  claimEventId: string;
  participantPubkey: string;
  txid: string;
  outputIndex: number;
  amountSat: string;
  fiatQuote: FiatAmount;
  rate: { source: string; bch_fiat: string; currency: string; quoted_at: number };
  createdAt: number;
}

// ── Helpers ────────────────────────────────────────────────────────────

/** Addressable coordinate for a campaign (NIP.md: "a" tag value). */
export function campaignCoord(merchantPubkey: string, dTag: string): string {
  return `${CAMPAIGN_KIND}:${merchantPubkey}:${dTag}`;
}

/** Parse an "a" coordinate into parts. Returns null if malformed. */
export function parseCampaignCoord(coord: string): { kind: number; pubkey: string; dTag: string } | null {
  const parts = (coord || '').split(':');
  if (parts.length < 3) return null;
  const kind = Number(parts[0]);
  if (kind !== CAMPAIGN_KIND) return null;
  const pubkey = parts[1];
  const dTag = parts.slice(2).join(':');
  if (!/^[0-9a-f]{64}$/i.test(pubkey) || !dTag) return null;
  return { kind, pubkey, dTag };
}

function tag(ev: Event, name: string): string | undefined {
  return ev.tags.find(t => t[0] === name)?.[1];
}

function isFiat(v: unknown): v is FiatAmount {
  return !!v && typeof v === 'object'
    && typeof (v as FiatAmount).currency === 'string'
    && typeof (v as FiatAmount).amount === 'string';
}

function isPaymentTarget(v: unknown): v is PaymentTarget {
  return !!v && typeof v === 'object'
    && typeof (v as PaymentTarget).address === 'string'
    && typeof (v as PaymentTarget).min_amount_sat === 'string';
}

/** Validate a snapshot object parsed from content. Returns it typed or null. */
function parseSnapshot(s: unknown): CampaignSnapshot | null {
  if (!s || typeof s !== 'object') return null;
  const o = s as Record<string, unknown>;
  if (o.action !== 'purchase') return null;
  if (o.status !== 'active' && o.status !== 'paused' && o.status !== 'completed') return null;
  if (o.verify !== 'auto' && o.verify !== 'manual' && o.verify !== 'hybrid') return null;
  if (!isFiat(o.reward) || !isFiat(o.budget)) return null;
  if (!isPaymentTarget(o.payment_target)) return null;
  const ttl = (o.rate_policy as { quote_ttl_sec?: unknown })?.quote_ttl_sec;
  return {
    action: 'purchase',
    status: o.status,
    title: typeof o.title === 'string' ? o.title : '',
    description: typeof o.description === 'string' ? o.description : '',
    reward: o.reward,
    budget: o.budget,
    verify: o.verify,
    payment_target: o.payment_target,
    rate_policy: { quote_ttl_sec: typeof ttl === 'number' && ttl > 0 ? ttl : DEFAULT_QUOTE_TTL_SEC },
    terms: typeof o.terms === 'string' ? o.terms : '',
  };
}

// ── Campaign (kind 38801) ───────────────────────────────────────────────

/**
 * Parse a campaign event. Author-trusted by construction: the merchant is the
 * event's own pubkey (callers MUST query by `authors`/validate per §18).
 */
export function parseCampaign(ev: Event): Campaign | null {
  if (ev.kind !== CAMPAIGN_KIND) return null;
  const dTag = tag(ev, 'd');
  if (!dTag) return null;
  let content: Record<string, unknown>;
  try { content = JSON.parse(ev.content); } catch { return null; }
  const snapshot = parseSnapshot(content);
  if (!snapshot) return null;
  const revision = typeof content.revision === 'number' ? content.revision : 0;
  const latest = content.latest_revision_id;
  const expTag = tag(ev, 'expiration');
  return {
    ...snapshot,
    eventId: ev.id,
    merchantPubkey: ev.pubkey,
    dTag,
    createdAt: ev.created_at,
    revision,
    latestRevisionId: typeof latest === 'string' ? latest : null,
    expiration: expTag ? Number(expTag) : undefined,
  };
}

export interface CampaignInput {
  dTag: string;
  snapshot: CampaignSnapshot;
  revision: number;
  latestRevisionId: string | null;
  expiration?: number;
}

/** Build the unsigned campaign event (kind 38801) content + tags. */
export function buildCampaignEvent(input: CampaignInput): { kind: number; content: string; tags: string[][] } {
  const content = {
    v: PROTOCOL_VERSION,
    ...input.snapshot,
    revision: input.revision,
    latest_revision_id: input.latestRevisionId,
  };
  const tags: string[][] = [
    ['d', input.dTag],
    ['t', MISSIONS_TAG],
    ['s', input.snapshot.status],
  ];
  if (input.expiration) tags.push(['expiration', String(input.expiration)]);
  return { kind: CAMPAIGN_KIND, content: JSON.stringify(content), tags };
}

// ── Revision (kind 8808) ────────────────────────────────────────────────

export function parseRevision(ev: Event): CampaignRevision | null {
  if (ev.kind !== REVISION_KIND) return null;
  const coord = tag(ev, 'a');
  const parsed = coord ? parseCampaignCoord(coord) : null;
  if (!parsed) return null;
  // Trust boundary: a revision is only valid from the campaign merchant.
  if (parsed.pubkey !== ev.pubkey) return null;
  let content: Record<string, unknown>;
  try { content = JSON.parse(ev.content); } catch { return null; }
  const snapshot = parseSnapshot(content.snapshot);
  if (!snapshot) return null;
  const revision = typeof content.revision === 'number' ? content.revision : NaN;
  if (!Number.isInteger(revision) || revision < 0) return null;
  const prev = content.prev_revision_id;
  return {
    eventId: ev.id,
    merchantPubkey: ev.pubkey,
    campaignDTag: parsed.dTag,
    createdAt: ev.created_at,
    revision,
    prevRevisionId: typeof prev === 'string' ? prev : null,
    changed: Array.isArray(content.changed) ? content.changed.filter(x => typeof x === 'string') : [],
    note: typeof content.note === 'string' ? content.note : '',
    snapshot,
  };
}

export function buildRevisionEvent(
  merchantPubkey: string,
  campaignDTag: string,
  revision: number,
  prevRevisionId: string | null,
  changed: string[],
  note: string,
  snapshot: CampaignSnapshot,
): { kind: number; content: string; tags: string[][] } {
  const tags: string[][] = [
    ['a', campaignCoord(merchantPubkey, campaignDTag)],
    ['p', merchantPubkey],
  ];
  if (revision >= 1 && prevRevisionId) tags.push(['e', prevRevisionId]);
  const content = {
    v: PROTOCOL_VERSION,
    revision,
    prev_revision_id: prevRevisionId,
    changed,
    note,
    snapshot,
  };
  return { kind: REVISION_KIND, content: JSON.stringify(content), tags };
}

/**
 * Walk the 8808 chain to the revision whose `snapshot` was in force at
 * `targetRevision`. Returns the snapshot, or null if that revision is not
 * present in `revisions` (NIP.md §9 → caller marks historical_state_unavailable).
 */
export function snapshotAtRevision(
  revisions: CampaignRevision[],
  targetRevision: number,
): CampaignSnapshot | null {
  const match = revisions.find(r => r.revision === targetRevision);
  return match ? match.snapshot : null;
}

// ── Referral (kind 8800) ────────────────────────────────────────────────

export function parseReferral(ev: Event): Referral | null {
  if (ev.kind !== REFERRAL_KIND) return null;
  const coord = tag(ev, 'a');
  const parsed = coord ? parseCampaignCoord(coord) : null;
  if (!parsed) return null;
  const code = tag(ev, 'r');
  if (!code) return null;
  return {
    eventId: ev.id,
    participantPubkey: ev.pubkey,
    campaignCoord: coord!,
    merchantPubkey: parsed.pubkey,
    code,
    createdAt: ev.created_at,
  };
}

/** Generate a cryptographically-random, PII-free referral code (NIP.md §5). */
export function generateReferralCode(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

export function buildReferralEvent(
  merchantPubkey: string,
  campaignDTag: string,
  code: string,
): { kind: number; content: string; tags: string[][] } {
  return {
    kind: REFERRAL_KIND,
    content: JSON.stringify({ v: PROTOCOL_VERSION, ref: code }),
    tags: [
      ['a', campaignCoord(merchantPubkey, campaignDTag)],
      ['p', merchantPubkey],
      ['r', code],
    ],
  };
}

// ── Conversion (kind 8801) ──────────────────────────────────────────────

export function parseConversion(ev: Event): Conversion | null {
  if (ev.kind !== CONVERSION_KIND) return null;
  const coord = tag(ev, 'a');
  const parsed = coord ? parseCampaignCoord(coord) : null;
  if (!parsed) return null;
  // Trust boundary: only the campaign merchant may author a conversion.
  if (parsed.pubkey !== ev.pubkey) return null;
  const referralEventId = tag(ev, 'e');
  const referrerPubkey = tag(ev, 'p');
  const code = tag(ev, 'r');
  if (!referralEventId || !referrerPubkey || !code) return null;
  let content: Record<string, unknown>;
  try { content = JSON.parse(ev.content); } catch { return null; }
  const mode = content.mode;
  if (mode !== 'auto' && mode !== 'manual') return null;
  const elig = content.eligibility as { merchant_authorized?: unknown } | undefined;
  const merchantAuthorized = elig?.merchant_authorized === true;

  let payment: ConversionPayment | undefined;
  if (mode === 'auto') {
    const p = content.payment as Record<string, unknown> | undefined;
    if (!p || typeof p.txid !== 'string' || typeof p.output_index !== 'number'
      || typeof p.amount_sat !== 'string' || typeof p.address !== 'string') {
      return null; // auto REQUIRES a well-formed payment object (NIP.md §7)
    }
    payment = {
      txid: p.txid, output_index: p.output_index, amount_sat: p.amount_sat, address: p.address,
    };
  } else if (content.payment !== undefined) {
    return null; // manual MUST NOT carry a payment object (NIP.md §7)
  }

  return {
    eventId: ev.id,
    merchantPubkey: ev.pubkey,
    campaignCoord: coord!,
    referralEventId,
    referrerPubkey,
    code,
    mode,
    merchantAuthorized,
    payment,
    createdAt: ev.created_at,
  };
}

export interface ConversionInput {
  merchantPubkey: string;
  campaignDTag: string;
  referralEventId: string;
  referrerPubkey: string;
  code: string;
  mode: ConversionMode;
  payment?: ConversionPayment;
}

export function buildConversionEvent(input: ConversionInput): { kind: number; content: string; tags: string[][] } {
  const content: Record<string, unknown> = {
    v: PROTOCOL_VERSION,
    mode: input.mode,
    eligibility: { merchant_authorized: true },
  };
  if (input.mode === 'auto') {
    if (!input.payment) throw new Error('auto conversion requires a payment object');
    content.payment = input.payment;
  }
  return {
    kind: CONVERSION_KIND,
    content: JSON.stringify(content),
    tags: [
      ['a', campaignCoord(input.merchantPubkey, input.campaignDTag)],
      ['e', input.referralEventId],
      ['p', input.referrerPubkey],
      ['r', input.code],
      ['m', input.mode],
    ],
  };
}

/** Enforce campaign.verify ↔ conversion.mode compatibility (NIP.md §7). */
export function conversionModeAllowed(campaignVerify: VerifyMode, mode: ConversionMode): boolean {
  if (campaignVerify === 'hybrid') return true;
  return campaignVerify === mode;
}

// ── Reward claim (kind 8802) ────────────────────────────────────────────

export function parseClaim(ev: Event): RewardClaim | null {
  if (ev.kind !== CLAIM_KIND) return null;
  const coord = tag(ev, 'a');
  const parsed = coord ? parseCampaignCoord(coord) : null;
  if (!parsed) return null;
  const conversionEventId = tag(ev, 'e');
  const merchantPubkey = tag(ev, 'p');
  if (!conversionEventId || !merchantPubkey) return null;
  let content: Record<string, unknown>;
  try { content = JSON.parse(ev.content); } catch { return null; }
  if (!isFiat(content.reward_quote)) return null;
  const rev = content.campaign_revision;
  return {
    eventId: ev.id,
    participantPubkey: ev.pubkey,
    campaignCoord: coord!,
    conversionEventId,
    merchantPubkey,
    rewardQuote: content.reward_quote,
    campaignRevision: typeof rev === 'number' ? rev : 0,
    createdAt: ev.created_at,
  };
}

export function buildClaimEvent(
  merchantPubkey: string,
  campaignDTag: string,
  conversionEventId: string,
  rewardQuote: FiatAmount,
  campaignRevision: number,
): { kind: number; content: string; tags: string[][] } {
  return {
    kind: CLAIM_KIND,
    content: JSON.stringify({ v: PROTOCOL_VERSION, reward_quote: rewardQuote, campaign_revision: campaignRevision }),
    tags: [
      ['a', campaignCoord(merchantPubkey, campaignDTag)],
      ['e', conversionEventId],
      ['p', merchantPubkey],
    ],
  };
}

// ── Payout broadcast (kind 8803) ────────────────────────────────────────

export function parsePayout(ev: Event): Payout | null {
  if (ev.kind !== PAYOUT_KIND) return null;
  const coord = tag(ev, 'a');
  const parsed = coord ? parseCampaignCoord(coord) : null;
  if (!parsed) return null;
  // Trust boundary: only the campaign merchant may author a payout.
  if (parsed.pubkey !== ev.pubkey) return null;
  const claimEventId = tag(ev, 'e');
  const participantPubkey = tag(ev, 'p');
  if (!claimEventId || !participantPubkey) return null;
  let content: Record<string, unknown>;
  try { content = JSON.parse(ev.content); } catch { return null; }
  if (typeof content.txid !== 'string' || typeof content.output_index !== 'number'
    || typeof content.amount_sat !== 'string' || !isFiat(content.fiat_quote)) {
    return null;
  }
  const rate = content.rate as Record<string, unknown> | undefined;
  if (!rate || typeof rate.source !== 'string' || typeof rate.bch_fiat !== 'string'
    || typeof rate.currency !== 'string' || typeof rate.quoted_at !== 'number') {
    return null;
  }
  return {
    eventId: ev.id,
    merchantPubkey: ev.pubkey,
    campaignCoord: coord!,
    claimEventId,
    participantPubkey,
    txid: content.txid,
    outputIndex: content.output_index,
    amountSat: content.amount_sat,
    fiatQuote: content.fiat_quote,
    rate: { source: rate.source, bch_fiat: rate.bch_fiat, currency: rate.currency, quoted_at: rate.quoted_at },
    createdAt: ev.created_at,
  };
}

export interface PayoutInput {
  merchantPubkey: string;
  campaignDTag: string;
  claimEventId: string;
  participantPubkey: string;
  txid: string;
  outputIndex: number;
  amountSat: string;
  fiatQuote: FiatAmount;
  rate: { source: string; bch_fiat: string; currency: string; quoted_at: number };
}

export function buildPayoutEvent(input: PayoutInput): { kind: number; content: string; tags: string[][] } {
  return {
    kind: PAYOUT_KIND,
    content: JSON.stringify({
      v: PROTOCOL_VERSION,
      txid: input.txid,
      output_index: input.outputIndex,
      amount_sat: input.amountSat,
      fiat_quote: input.fiatQuote,
      rate: input.rate,
    }),
    tags: [
      ['e', input.claimEventId],
      ['p', input.participantPubkey],
      ['a', campaignCoord(input.merchantPubkey, input.campaignDTag)],
      ['txid', input.txid],
    ],
  };
}

// ── Quote staleness (NIP.md §12) ────────────────────────────────────────
/** True when a payout's rate quote is older than the campaign's TTL. */
export function isQuoteStale(payout: Payout, quoteTtlSec: number, eventCreatedAt?: number): boolean {
  const ref = eventCreatedAt ?? payout.createdAt;
  return ref - payout.rate.quoted_at > quoteTtlSec;
}
