import { describe, it, expect } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from 'nostr-tools';
import {
  buildCampaignEvent, parseCampaign,
  buildRevisionEvent, parseRevision, snapshotAtRevision,
  buildReferralEvent, parseReferral, generateReferralCode,
  buildConversionEvent, parseConversion, conversionModeAllowed,
  buildClaimEvent, parseClaim,
  buildPayoutEvent, parsePayout,
  campaignCoord, parseCampaignCoord,
  CAMPAIGN_KIND, type CampaignSnapshot,
} from './missions';

const merchantSk = generateSecretKey();
const merchantPk = getPublicKey(merchantSk);
const participantSk = generateSecretKey();
const participantPk = getPublicKey(participantSk);

function sign(sk: Uint8Array, tmpl: { kind: number; content: string; tags: string[][] }): Event {
  return finalizeEvent({ ...tmpl, created_at: Math.floor(Date.now() / 1000) }, sk);
}

const snapshot: CampaignSnapshot = {
  action: 'purchase',
  status: 'active',
  title: 'Refer a friend',
  description: 'Get $10 for every friend who buys',
  reward: { currency: 'USD', amount: '10.00' },
  budget: { currency: 'USD', amount: '500.00' },
  verify: 'hybrid',
  payment_target: { address: 'bitcoincash:qmerchant', min_amount_sat: '50000' },
  rate_policy: { quote_ttl_sec: 300 },
  terms: 'One per customer',
};

describe('campaign coordinate', () => {
  it('builds and parses a coordinate', () => {
    const coord = campaignCoord(merchantPk, 'camp1');
    expect(coord).toBe(`${CAMPAIGN_KIND}:${merchantPk}:camp1`);
    const parsed = parseCampaignCoord(coord);
    expect(parsed).toEqual({ kind: CAMPAIGN_KIND, pubkey: merchantPk, dTag: 'camp1' });
  });
  it('rejects a wrong-kind coordinate', () => {
    expect(parseCampaignCoord(`1:${merchantPk}:x`)).toBeNull();
  });
});

describe('campaign (38801)', () => {
  it('round-trips through build + parse', () => {
    const tmpl = buildCampaignEvent({ dTag: 'camp1', snapshot, revision: 0, latestRevisionId: 'rev0id' });
    const ev = sign(merchantSk, tmpl);
    const c = parseCampaign(ev)!;
    expect(c).not.toBeNull();
    expect(c.merchantPubkey).toBe(merchantPk);
    expect(c.dTag).toBe('camp1');
    expect(c.reward.amount).toBe('10.00');
    expect(c.verify).toBe('hybrid');
    expect(c.revision).toBe(0);
    expect(c.latestRevisionId).toBe('rev0id');
    expect(c.status).toBe('active');
  });
  it('carries the discovery + status tags', () => {
    const tmpl = buildCampaignEvent({ dTag: 'camp1', snapshot, revision: 0, latestRevisionId: 'x' });
    expect(tmpl.tags).toContainEqual(['t', 'bch-missions']);
    expect(tmpl.tags).toContainEqual(['s', 'active']);
    expect(tmpl.tags).toContainEqual(['d', 'camp1']);
  });
  it('rejects a non-purchase action', () => {
    const ev = sign(merchantSk, {
      kind: CAMPAIGN_KIND,
      content: JSON.stringify({ ...snapshot, action: 'signup', revision: 0, latest_revision_id: null }),
      tags: [['d', 'c'], ['t', 'bch-missions']],
    });
    expect(parseCampaign(ev)).toBeNull();
  });
  it('rejects missing d tag', () => {
    const ev = sign(merchantSk, { kind: CAMPAIGN_KIND, content: JSON.stringify(snapshot), tags: [] });
    expect(parseCampaign(ev)).toBeNull();
  });
});

describe('revision (8808) history', () => {
  it('round-trips and enforces merchant authorship', () => {
    const tmpl = buildRevisionEvent(merchantPk, 'camp1', 1, 'rev0id', ['reward'], 'raised reward', snapshot);
    const ev = sign(merchantSk, tmpl);
    const r = parseRevision(ev)!;
    expect(r.revision).toBe(1);
    expect(r.prevRevisionId).toBe('rev0id');
    expect(r.snapshot.reward.amount).toBe('10.00');
    expect(r.campaignDTag).toBe('camp1');
  });
  it('rejects a revision whose author is not the campaign merchant', () => {
    const tmpl = buildRevisionEvent(merchantPk, 'camp1', 1, 'rev0id', [], '', snapshot);
    // Signed by a DIFFERENT key than the coord merchant → must be rejected.
    const ev = sign(participantSk, tmpl);
    expect(parseRevision(ev)).toBeNull();
  });
  it('reconstructs the snapshot at a historical revision', () => {
    const rev0 = parseRevision(sign(merchantSk,
      buildRevisionEvent(merchantPk, 'c', 0, null, [], 'create', { ...snapshot, reward: { currency: 'USD', amount: '5.00' } })))!;
    const rev1 = parseRevision(sign(merchantSk,
      buildRevisionEvent(merchantPk, 'c', 1, rev0.eventId, ['reward'], 'raise', snapshot)))!;
    const atZero = snapshotAtRevision([rev0, rev1], 0);
    expect(atZero?.reward.amount).toBe('5.00');
    const atOne = snapshotAtRevision([rev0, rev1], 1);
    expect(atOne?.reward.amount).toBe('10.00');
    expect(snapshotAtRevision([rev0, rev1], 2)).toBeNull(); // → historical_state_unavailable
  });
});

describe('referral (8800)', () => {
  it('generates a 32-hex-char PII-free code', () => {
    const code = generateReferralCode();
    expect(code).toMatch(/^[0-9a-f]{32}$/);
    expect(generateReferralCode()).not.toBe(code); // random
  });
  it('round-trips, authored by the participant', () => {
    const code = generateReferralCode();
    const ev = sign(participantSk, buildReferralEvent(merchantPk, 'camp1', code));
    const r = parseReferral(ev)!;
    expect(r.participantPubkey).toBe(participantPk);
    expect(r.merchantPubkey).toBe(merchantPk);
    expect(r.code).toBe(code);
  });
});

describe('conversion (8801)', () => {
  it('round-trips a manual conversion (no payment)', () => {
    const ev = sign(merchantSk, buildConversionEvent({
      merchantPubkey: merchantPk, campaignDTag: 'camp1',
      referralEventId: 'refid', referrerPubkey: participantPk, code: 'abc', mode: 'manual',
    }));
    const c = parseConversion(ev)!;
    expect(c.mode).toBe('manual');
    expect(c.merchantAuthorized).toBe(true);
    expect(c.payment).toBeUndefined();
  });
  it('round-trips an auto conversion with payment', () => {
    const ev = sign(merchantSk, buildConversionEvent({
      merchantPubkey: merchantPk, campaignDTag: 'camp1',
      referralEventId: 'refid', referrerPubkey: participantPk, code: 'abc', mode: 'auto',
      payment: { txid: 'a'.repeat(64), output_index: 0, amount_sat: '50000', address: 'bitcoincash:qmerchant' },
    }));
    const c = parseConversion(ev)!;
    expect(c.mode).toBe('auto');
    expect(c.payment?.amount_sat).toBe('50000');
  });
  it('rejects a conversion not authored by the merchant', () => {
    const ev = sign(participantSk, buildConversionEvent({
      merchantPubkey: merchantPk, campaignDTag: 'camp1',
      referralEventId: 'refid', referrerPubkey: participantPk, code: 'abc', mode: 'manual',
    }));
    expect(parseConversion(ev)).toBeNull();
  });
  it('rejects an auto conversion missing its payment object', () => {
    const ev = sign(merchantSk, {
      kind: 8801,
      content: JSON.stringify({ v: '0.1.0', mode: 'auto', eligibility: { merchant_authorized: true } }),
      tags: [['a', campaignCoord(merchantPk, 'camp1')], ['e', 'r'], ['p', participantPk], ['r', 'abc'], ['m', 'auto']],
    });
    expect(parseConversion(ev)).toBeNull();
  });
  it('rejects a manual conversion that wrongly carries a payment object', () => {
    const ev = sign(merchantSk, {
      kind: 8801,
      content: JSON.stringify({ v: '0.1.0', mode: 'manual', eligibility: { merchant_authorized: true },
        payment: { txid: 'a'.repeat(64), output_index: 0, amount_sat: '1', address: 'x' } }),
      tags: [['a', campaignCoord(merchantPk, 'camp1')], ['e', 'r'], ['p', participantPk], ['r', 'abc'], ['m', 'manual']],
    });
    expect(parseConversion(ev)).toBeNull();
  });
  it('enforces verify ↔ mode rules', () => {
    expect(conversionModeAllowed('hybrid', 'auto')).toBe(true);
    expect(conversionModeAllowed('hybrid', 'manual')).toBe(true);
    expect(conversionModeAllowed('auto', 'manual')).toBe(false);
    expect(conversionModeAllowed('manual', 'auto')).toBe(false);
    expect(conversionModeAllowed('auto', 'auto')).toBe(true);
  });
});

describe('claim (8802) + payout (8803)', () => {
  it('round-trips a claim', () => {
    const ev = sign(participantSk, buildClaimEvent(
      merchantPk, 'camp1', 'convid', { currency: 'USD', amount: '10.00' }, 3));
    const c = parseClaim(ev)!;
    expect(c.participantPubkey).toBe(participantPk);
    expect(c.conversionEventId).toBe('convid');
    expect(c.rewardQuote.amount).toBe('10.00');
    expect(c.campaignRevision).toBe(3);
  });
  it('round-trips a payout authored by the merchant', () => {
    const ev = sign(merchantSk, buildPayoutEvent({
      merchantPubkey: merchantPk, campaignDTag: 'camp1', claimEventId: 'claimid',
      participantPubkey: participantPk, txid: 'b'.repeat(64), outputIndex: 1, amountSat: '4000000',
      fiatQuote: { currency: 'USD', amount: '10.00' },
      rate: { source: 'blockchair', bch_fiat: '250.00', currency: 'USD', quoted_at: 1700000000 },
    }));
    const p = parsePayout(ev)!;
    expect(p.merchantPubkey).toBe(merchantPk);
    expect(p.outputIndex).toBe(1);
    expect(p.amountSat).toBe('4000000');
    expect(p.rate.source).toBe('blockchair');
  });
  it('rejects a payout not authored by the merchant', () => {
    const ev = sign(participantSk, buildPayoutEvent({
      merchantPubkey: merchantPk, campaignDTag: 'camp1', claimEventId: 'claimid',
      participantPubkey: participantPk, txid: 'b'.repeat(64), outputIndex: 1, amountSat: '4000000',
      fiatQuote: { currency: 'USD', amount: '10.00' },
      rate: { source: 'blockchair', bch_fiat: '250.00', currency: 'USD', quoted_at: 1700000000 },
    }));
    expect(parsePayout(ev)).toBeNull();
  });
});
