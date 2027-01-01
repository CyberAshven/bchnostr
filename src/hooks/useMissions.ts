// ── BCH Missions — React data hooks ───────────────────────────────────
//
// Thin hooks over the existing useNostrQuery/useNostrPublish infrastructure.
// They reuse the app's relay pool, Data Saver limits, dedupe-by-id, and signer
// unchanged. All parsing/validation (incl. trust boundaries) happens in
// src/lib/missions.ts.

import { useMemo } from 'react';
import { useNostrQuery } from './useNostrQuery';
import {
  CAMPAIGN_KIND, REVISION_KIND, REFERRAL_KIND, CONVERSION_KIND, CLAIM_KIND, PAYOUT_KIND,
  MISSIONS_TAG,
  parseCampaign, parseRevision, parseReferral, parseConversion, parseClaim, parsePayout,
  campaignCoord,
  type Campaign, type CampaignRevision, type Referral, type Conversion, type RewardClaim, type Payout,
} from '../lib/missions';

/** All active/known campaigns (discovery feed). Newest-per-campaign wins. */
export function useCampaigns(opts: { onlyActive?: boolean } = {}): {
  campaigns: Campaign[];
  loading: boolean;
  refetch: () => void;
} {
  const { events, loading, refetch } = useNostrQuery({
    filters: [{ kinds: [CAMPAIGN_KIND], '#t': [MISSIONS_TAG], limit: 200 }],
    enabled: true,
    allRelays: true,
  });

  const campaigns = useMemo(() => {
    // useNostrQuery already dedupes replaceable events (newest per author+kind+d),
    // so each (merchant, dTag) appears once.
    const parsed = events.map(parseCampaign).filter((c): c is Campaign => c !== null);
    const filtered = opts.onlyActive ? parsed.filter(c => c.status === 'active') : parsed;
    return filtered.sort((a, b) => b.createdAt - a.createdAt);
  }, [events, opts.onlyActive]);

  return { campaigns, loading, refetch };
}

/** A single campaign by merchant + dTag, author-filtered (NIP.md §18). */
export function useCampaign(merchantPubkey: string | undefined, dTag: string | undefined): {
  campaign: Campaign | null;
  loading: boolean;
  refetch: () => void;
} {
  const { events, loading, refetch } = useNostrQuery({
    filters: merchantPubkey && dTag
      ? [{ kinds: [CAMPAIGN_KIND], authors: [merchantPubkey], '#d': [dTag], limit: 1 }]
      : [],
    enabled: !!(merchantPubkey && dTag),
    allRelays: true,
  });
  const campaign = useMemo(() => {
    const parsed = events.map(parseCampaign).filter((c): c is Campaign => c !== null);
    return parsed.sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  }, [events]);
  return { campaign, loading, refetch };
}

/** The 8808 revision history for a campaign (author-filtered to the merchant). */
export function useCampaignRevisions(merchantPubkey: string | undefined, dTag: string | undefined): {
  revisions: CampaignRevision[];
  loading: boolean;
} {
  const coord = merchantPubkey && dTag ? campaignCoord(merchantPubkey, dTag) : '';
  const { events, loading } = useNostrQuery({
    filters: coord
      ? [{ kinds: [REVISION_KIND], authors: [merchantPubkey!], '#a': [coord], limit: 100 }]
      : [],
    enabled: !!coord,
  });
  const revisions = useMemo(() => {
    return events.map(parseRevision).filter((r): r is CampaignRevision => r !== null)
      .sort((a, b) => a.revision - b.revision);
  }, [events]);
  return { revisions, loading };
}

/** Campaigns owned by one merchant (their management view). */
export function useMerchantCampaigns(merchantPubkey: string | undefined): {
  campaigns: Campaign[];
  loading: boolean;
  refetch: () => void;
} {
  const { events, loading, refetch } = useNostrQuery({
    filters: merchantPubkey ? [{ kinds: [CAMPAIGN_KIND], authors: [merchantPubkey], limit: 100 }] : [],
    enabled: !!merchantPubkey,
    allRelays: true,
  });
  const campaigns = useMemo(() =>
    events.map(parseCampaign).filter((c): c is Campaign => c !== null)
      .sort((a, b) => b.createdAt - a.createdAt),
  [events]);
  return { campaigns, loading, refetch };
}

/** Referrals for a campaign (public; any participant may author). */
export function useReferrals(coord: string | undefined): { referrals: Referral[]; loading: boolean } {
  const { events, loading } = useNostrQuery({
    filters: coord ? [{ kinds: [REFERRAL_KIND], '#a': [coord], limit: 500 }] : [],
    enabled: !!coord,
    allRelays: true,
  });
  const referrals = useMemo(() =>
    events.map(parseReferral).filter((r): r is Referral => r !== null), [events]);
  return { referrals, loading };
}

/** A participant's own referrals across all campaigns. */
export function useMyReferrals(participantPubkey: string | undefined): { referrals: Referral[]; loading: boolean } {
  const { events, loading } = useNostrQuery({
    filters: participantPubkey ? [{ kinds: [REFERRAL_KIND], authors: [participantPubkey], limit: 200 }] : [],
    enabled: !!participantPubkey,
    allRelays: true,
  });
  const referrals = useMemo(() =>
    events.map(parseReferral).filter((r): r is Referral => r !== null)
      .sort((a, b) => b.createdAt - a.createdAt), [events]);
  return { referrals, loading };
}

/** Conversions for a campaign, author-filtered to the merchant (NIP.md §18). */
export function useConversions(coord: string | undefined, merchantPubkey: string | undefined): {
  conversions: Conversion[];
  loading: boolean;
} {
  const { events, loading } = useNostrQuery({
    filters: coord && merchantPubkey
      ? [{ kinds: [CONVERSION_KIND], authors: [merchantPubkey], '#a': [coord], limit: 500 }]
      : [],
    enabled: !!(coord && merchantPubkey),
    allRelays: true,
  });
  const conversions = useMemo(() =>
    events.map(parseConversion).filter((c): c is Conversion => c !== null)
      .sort((a, b) => b.createdAt - a.createdAt), [events]);
  return { conversions, loading };
}

/** Reward claims for a campaign (participant-authored). */
export function useClaims(coord: string | undefined): { claims: RewardClaim[]; loading: boolean; refetch: () => void } {
  const { events, loading, refetch } = useNostrQuery({
    filters: coord ? [{ kinds: [CLAIM_KIND], '#a': [coord], limit: 500 }] : [],
    enabled: !!coord,
    allRelays: true,
  });
  const claims = useMemo(() =>
    events.map(parseClaim).filter((c): c is RewardClaim => c !== null)
      .sort((a, b) => b.createdAt - a.createdAt), [events]);
  return { claims, loading, refetch };
}

/** Payouts for a campaign, author-filtered to the merchant (NIP.md §18). */
export function usePayouts(coord: string | undefined, merchantPubkey: string | undefined): {
  payouts: Payout[];
  loading: boolean;
  refetch: () => void;
} {
  const { events, loading, refetch } = useNostrQuery({
    filters: coord && merchantPubkey
      ? [{ kinds: [PAYOUT_KIND], authors: [merchantPubkey], '#a': [coord], limit: 500 }]
      : [],
    enabled: !!(coord && merchantPubkey),
    allRelays: true,
  });
  const payouts = useMemo(() =>
    events.map(parsePayout).filter((p): p is Payout => p !== null)
      .sort((a, b) => b.createdAt - a.createdAt), [events]);
  return { payouts, loading, refetch };
}
