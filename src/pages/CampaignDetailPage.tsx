import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Target, Coins, Loader2, Share2, AlertTriangle, ShieldCheck, Check,
  Copy, Users, Wallet, ArrowLeft, ClipboardCheck, ExternalLink,
} from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useNostrProfile } from '../hooks/useNostrQuery';
import {
  useCampaign, useCampaignRevisions, useReferrals, useMyReferrals,
  useConversions, useClaims, usePayouts,
} from '../hooks/useMissions';
import {
  buildReferralEvent, buildClaimEvent, generateReferralCode, campaignCoord,
  type Campaign, type Referral, type Conversion, type RewardClaim, type Payout,
} from '../lib/missions';
import { BCHLogo } from '../components/Layout';
import MissionPayoutModal from '../components/MissionPayoutModal';

// ── BCH Missions — one campaign (participant + merchant views) ─────────
//
// This page is the hub referral links point at, and the place merchants
// review conversions and pay out rewards. Trust boundaries from NIP.md §18
// are already enforced in the hooks (conversions/payouts are author-filtered
// to the merchant); the page only renders what those return.

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 10)}…${npub.slice(-4)}`;
  } catch {
    return `${pubkey.slice(0, 8)}…`;
  }
}

function MerchantName({ pubkey }: { pubkey: string }) {
  const { profile } = useNostrProfile(pubkey);
  const name = profile?.display_name || profile?.name;
  return <span>{name || shortNpub(pubkey)}</span>;
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* clipboard unavailable */ }
  }, [value]);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="font-mono text-xs truncate">{value}</p>
      </div>
      <button onClick={copy} className="no-navigate shrink-0 inline-flex items-center gap-1 text-xs font-semibold text-primary px-2 py-1 rounded-md hover:bg-primary/10">
        {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

// ── Participant: join & get my referral link ──────────────────────────

function ParticipantPanel({ campaign }: { campaign: Campaign }) {
  const { user } = useCurrentUser();
  const { publish } = useNostrPublish();
  const coord = campaignCoord(campaign.merchantPubkey, campaign.dTag);
  const { referrals: mine } = useMyReferrals(user?.pubkey);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [localCode, setLocalCode] = useState<string | null>(null);

  // A referral the current user already created for THIS campaign.
  const existing: Referral | null = useMemo(() => {
    const found = mine.find(r => r.campaignCoord === coord);
    return found ?? null;
  }, [mine, coord]);

  const code = existing?.code ?? localCode;

  const join = useCallback(async () => {
    setErr(null);
    if (!user?.pubkey) { setErr('Please log in to join this campaign.'); return; }
    setBusy(true);
    try {
      const newCode = generateReferralCode();
      await publish({
        ...buildReferralEvent(campaign.merchantPubkey, campaign.dTag, newCode),
        created_at: Math.floor(Date.now() / 1000),
      });
      setLocalCode(newCode);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not create your referral link.');
    } finally {
      setBusy(false);
    }
  }, [user, publish, campaign]);

  const shareUrl = code
    ? `${window.location.origin}/missions/${nip19.npubEncode(campaign.merchantPubkey)}/${encodeURIComponent(campaign.dTag)}?ref=${code}`
    : '';

  return (
    <div className="glass-card rounded-2xl p-5 border border-border/60 space-y-4">
      <h2 className="font-bold text-lg flex items-center gap-2">
        <Share2 className="w-5 h-5 text-primary" /> Your referral link
      </h2>

      {!code && (
        <>
          <p className="text-sm text-muted-foreground">
            Join this campaign to get a unique, PII-free referral code. Share it; when someone you
            referred makes a qualifying purchase, you can claim the reward.
          </p>
          {err && <p className="text-sm text-red-500 flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />{err}</p>}
          <button onClick={join} disabled={busy || !user}
            className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-bold flex items-center justify-center gap-2 disabled:opacity-60">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Share2 className="w-4 h-4" />}
            {user ? 'Join & get my link' : 'Log in to join'}
          </button>
        </>
      )}

      {code && (
        <>
          <p className="text-sm text-muted-foreground">
            Share this link. The reward of{' '}
            <span className="font-semibold text-bch-gradient">{campaign.reward.amount} {campaign.reward.currency}</span>{' '}
            is paid in BCH after the merchant verifies the conversion.
          </p>
          <CopyRow label="Referral link" value={shareUrl} />
          <CopyRow label="Referral code" value={code} />
          <div className="rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-xs p-3 flex gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              You’re in. To receive a reward, give the merchant your BCH address privately
              (never post it publicly) when they confirm your conversion.
            </span>
          </div>
        </>
      )}
    </div>
  );
}

// ── Participant: claim a reward for a verified conversion ──────────────

function ClaimButton({ campaign, conversion, alreadyClaimed, onClaimed }: {
  campaign: Campaign;
  conversion: Conversion;
  alreadyClaimed: boolean;
  onClaimed: () => void;
}) {
  const { user } = useCurrentUser();
  const { publish } = useNostrPublish();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Only the referrer the conversion credits may claim.
  const isMine = user?.pubkey === conversion.referrerPubkey;

  const claim = useCallback(async () => {
    setErr(null);
    setBusy(true);
    try {
      await publish({
        ...buildClaimEvent(
          campaign.merchantPubkey, campaign.dTag, conversion.eventId,
          campaign.reward, campaign.revision,
        ),
        created_at: Math.floor(Date.now() / 1000),
      });
      onClaimed();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not file your claim.');
    } finally {
      setBusy(false);
    }
  }, [publish, campaign, conversion, onClaimed]);

  if (!isMine) return null;

  if (alreadyClaimed) {
    return <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1"><ClipboardCheck className="w-3.5 h-3.5" /> Claim filed</span>;
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button onClick={claim} disabled={busy}
        className="no-navigate inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-60">
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Coins className="w-3.5 h-3.5" />}
        Claim reward
      </button>
      {err && <span className="text-[11px] text-red-500">{err}</span>}
    </div>
  );
}

// ── Merchant: review conversions and pay claims ───────────────────────

function MerchantPanel({ campaign }: { campaign: Campaign }) {
  const coord = campaignCoord(campaign.merchantPubkey, campaign.dTag);
  const { referrals } = useReferrals(coord);
  const { conversions } = useConversions(coord, campaign.merchantPubkey);
  const { claims, refetch: refetchClaims } = useClaims(coord);
  const { payouts, refetch: refetchPayouts } = usePayouts(coord, campaign.merchantPubkey);
  const [paying, setPaying] = useState<RewardClaim | null>(null);

  const paidClaimIds = useMemo(() => new Set(payouts.map(p => p.claimEventId)), [payouts]);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Referrers" value={referrals.length} icon={<Users className="w-4 h-4" />} />
        <Stat label="Conversions" value={conversions.length} icon={<Target className="w-4 h-4" />} />
        <Stat label="Paid out" value={payouts.length} icon={<Wallet className="w-4 h-4" />} />
      </div>

      <div className="glass-card rounded-2xl p-5 border border-border/60">
        <h3 className="font-bold mb-3">Reward claims</h3>
        {claims.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No claims yet. Participants file a claim once you’ve recorded their conversion.
          </p>
        )}
        <div className="space-y-2">
          {claims.map(c => {
            const paid = paidClaimIds.has(c.eventId);
            return (
              <div key={c.eventId} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{c.rewardQuote.amount} {c.rewardQuote.currency}</p>
                  <p className="text-xs text-muted-foreground truncate">to {shortNpub(c.participantPubkey)} · rev {c.campaignRevision}</p>
                </div>
                {paid ? (
                  <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" /> Paid</span>
                ) : (
                  <button onClick={() => setPaying(c)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold">
                    <Wallet className="w-3.5 h-3.5" /> Pay reward
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {payouts.length > 0 && (
        <div className="glass-card rounded-2xl p-5 border border-border/60">
          <h3 className="font-bold mb-3">Payout history</h3>
          <div className="space-y-2">
            {payouts.map(p => <PayoutRow key={p.eventId} p={p} />)}
          </div>
        </div>
      )}

      {paying && (
        <MissionPayoutModal
          campaign={campaign}
          claim={paying}
          onClose={() => setPaying(null)}
          onPaid={() => { refetchPayouts(); refetchClaims(); }}
        />
      )}
    </div>
  );
}

function PayoutRow({ p }: { p: Payout }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold">{p.amountSat} sats</p>
        <p className="text-xs text-muted-foreground truncate">
          {p.fiatQuote.amount} {p.fiatQuote.currency} → {shortNpub(p.participantPubkey)}
        </p>
      </div>
      <a href={`https://blockchair.com/bitcoin-cash/transaction/${p.txid}`} target="_blank" rel="noopener noreferrer"
        className="no-navigate shrink-0 inline-flex items-center gap-1 text-xs font-semibold text-primary">
        tx <ExternalLink className="w-3 h-3" />
      </a>
    </div>
  );
}

function Stat({ label, value, icon }: { label: string; value: number; icon: React.ReactNode }) {
  return (
    <div className="glass-card rounded-xl p-3 border border-border/60 text-center">
      <div className="flex items-center justify-center gap-1 text-muted-foreground mb-1">{icon}</div>
      <p className="text-xl font-extrabold">{value}</p>
      <p className="text-[11px] text-muted-foreground">{label}</p>
    </div>
  );
}

// ── Participant: conversions crediting me + my claims ──────────────────

function MyConversionsPanel({ campaign }: { campaign: Campaign }) {
  const { user } = useCurrentUser();
  const coord = campaignCoord(campaign.merchantPubkey, campaign.dTag);
  const { conversions } = useConversions(coord, campaign.merchantPubkey);
  const { claims, refetch } = useClaims(coord);

  const mine = useMemo(
    () => conversions.filter(c => c.referrerPubkey === user?.pubkey),
    [conversions, user?.pubkey],
  );
  const claimedConversionIds = useMemo(
    () => new Set(claims.filter(c => c.participantPubkey === user?.pubkey).map(c => c.conversionEventId)),
    [claims, user?.pubkey],
  );

  if (!user || mine.length === 0) return null;

  return (
    <div className="glass-card rounded-2xl p-5 border border-border/60 space-y-3">
      <h3 className="font-bold">Conversions credited to you</h3>
      <div className="space-y-2">
        {mine.map(cv => (
          <div key={cv.eventId} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold">{campaign.reward.amount} {campaign.reward.currency}</p>
              <p className="text-xs text-muted-foreground">verified via {cv.mode}</p>
            </div>
            <ClaimButton
              campaign={campaign}
              conversion={cv}
              alreadyClaimed={claimedConversionIds.has(cv.eventId)}
              onClaimed={refetch}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────

export default function CampaignDetailPage() {
  const { npub, dTag } = useParams<{ npub: string; dTag: string }>();
  const { user } = useCurrentUser();

  const merchantPubkey = useMemo(() => {
    if (!npub) return undefined;
    try {
      const dec = nip19.decode(npub);
      if (dec.type === 'npub') return dec.data as string;
    } catch { /* malformed */ }
    return undefined;
  }, [npub]);

  const decodedDTag = useMemo(() => {
    try { return dTag ? decodeURIComponent(dTag) : undefined; } catch { return dTag; }
  }, [dTag]);

  const { campaign, loading } = useCampaign(merchantPubkey, decodedDTag);
  useCampaignRevisions(merchantPubkey, decodedDTag); // warm the revision cache

  // Record the referral code from the URL, so a referred visitor's own join
  // (and later reward routing) is traceable. We just surface it to the user.
  const refCode = useMemo(() => new URLSearchParams(window.location.search).get('ref'), []);
  const [savedRef, setSavedRef] = useState(false);
  useEffect(() => {
    if (refCode) {
      try { sessionStorage.setItem('bchnostr:mission-ref', refCode); setSavedRef(true); } catch { /* ignore */ }
    }
  }, [refCode]);

  const isMerchant = !!(user?.pubkey && merchantPubkey && user.pubkey === merchantPubkey);

  if (loading) {
    return <div className="flex justify-center py-20"><Loader2 className="w-7 h-7 animate-spin text-muted-foreground" /></div>;
  }

  if (!campaign) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <Target className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
        <h1 className="text-xl font-bold">Campaign not found</h1>
        <p className="text-sm text-muted-foreground mt-1">This BCH Missions campaign isn’t available.</p>
        <Link to="/missions" className="inline-block mt-4 text-primary font-semibold">← Back to Missions</Link>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 space-y-5">
      <Link to="/missions" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="w-4 h-4" /> All missions
      </Link>

      <header className="glass-card rounded-2xl p-6 border border-border/60">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-extrabold flex items-center gap-2">
              {campaign.title || 'Untitled campaign'} <BCHLogo size={20} />
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              by <MerchantName pubkey={campaign.merchantPubkey} />
            </p>
          </div>
          {campaign.status !== 'active' && (
            <span className="text-xs uppercase tracking-wide px-2 py-1 rounded-full bg-muted text-muted-foreground">{campaign.status}</span>
          )}
        </div>

        {campaign.description && <p className="text-sm mt-3 whitespace-pre-wrap">{campaign.description}</p>}

        <div className="flex flex-wrap items-center gap-4 mt-4 text-sm">
          <span className="inline-flex items-center gap-1 font-semibold text-bch-gradient">
            <Coins className="w-4 h-4" /> {campaign.reward.amount} {campaign.reward.currency} reward
          </span>
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Target className="w-4 h-4" /> budget {campaign.budget.amount} {campaign.budget.currency}
          </span>
        </div>

        {campaign.terms && (
          <p className="mt-3 text-xs text-muted-foreground"><strong>Terms:</strong> {campaign.terms}</p>
        )}

        <div className="mt-4 rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400 text-xs p-3 flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>Budget is a merchant commitment, not escrow. Rewards are paid directly in BCH with the merchant’s explicit approval.</span>
        </div>
      </header>

      {savedRef && refCode && (
        <div className="rounded-lg bg-primary/10 text-primary text-sm p-3 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          You arrived via a referral link. Make a qualifying purchase to support your referrer.
        </div>
      )}

      {isMerchant ? (
        <MerchantPanel campaign={campaign} />
      ) : (
        <>
          <ParticipantPanel campaign={campaign} />
          <MyConversionsPanel campaign={campaign} />
        </>
      )}

      <p className="pt-4 text-center text-xs text-muted-foreground">
        BCH Missions is an open Nostr protocol. Vibed with{' '}
        <a href="https://shakespeare.diy" target="_blank" rel="noopener noreferrer" className="underline">Shakespeare</a>.
      </p>
    </div>
  );
}
