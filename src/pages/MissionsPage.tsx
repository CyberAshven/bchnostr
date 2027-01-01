import React, { useState, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Target, Plus, Users, Coins, Loader2, Megaphone, Share2,
  AlertTriangle, Store, Tag, X,
} from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useBusinessProfile } from '../hooks/useBusinessProfile';
import { useCampaigns, useMerchantCampaigns, useMyReferrals } from '../hooks/useMissions';
import {
  buildCampaignEvent, buildRevisionEvent, buildReferralEvent,
  generateReferralCode, campaignCoord,
  type Campaign, type CampaignSnapshot, type VerifyMode,
} from '../lib/missions';
import { BCHLogo } from '../components/Layout';

type Tab = 'browse' | 'mine' | 'merchant';

// ── Small shared pieces ──────────────────────────────────────────────

function VerifyBadge({ mode }: { mode: VerifyMode }) {
  const label = mode === 'auto' ? 'Auto-verified' : mode === 'manual' ? 'Merchant-confirmed' : 'Hybrid';
  const cls = mode === 'auto'
    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
    : mode === 'manual'
      ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
      : 'bg-blue-500/15 text-blue-600 dark:text-blue-400';
  return <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${cls}`}>{label}</span>;
}

function campaignHref(c: Campaign): string {
  const npub = nip19.npubEncode(c.merchantPubkey);
  return `/missions/${npub}/${encodeURIComponent(c.dTag)}`;
}

function CampaignCard({ c }: { c: Campaign }) {
  return (
    <Link
      to={campaignHref(c)}
      className="block glass-card rounded-2xl p-5 hover:shadow-lg transition-shadow border border-border/60"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-bold text-lg truncate">{c.title || 'Untitled campaign'}</h3>
          <p className="text-sm text-muted-foreground line-clamp-2 mt-1">{c.description}</p>
        </div>
        <VerifyBadge mode={c.verify} />
      </div>
      <div className="flex items-center gap-4 mt-4 text-sm">
        <span className="inline-flex items-center gap-1 font-semibold text-bch-gradient">
          <Coins className="w-4 h-4" /> {c.reward.amount} {c.reward.currency}
        </span>
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <Target className="w-4 h-4" /> budget {c.budget.amount} {c.budget.currency}
        </span>
        {c.status !== 'active' && (
          <span className="text-xs uppercase tracking-wide text-muted-foreground">{c.status}</span>
        )}
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">
        Merchant-committed budget — not escrowed or guaranteed.
      </p>
    </Link>
  );
}

// ── Campaign create / edit form ──────────────────────────────────────

interface CampaignFormValues {
  title: string;
  description: string;
  rewardAmount: string;
  budgetAmount: string;
  currency: string;
  verify: VerifyMode;
  paymentAddress: string;
  minAmountSat: string;
  terms: string;
}

const EMPTY_FORM: CampaignFormValues = {
  title: '', description: '', rewardAmount: '', budgetAmount: '', currency: 'USD',
  verify: 'manual', paymentAddress: '', minAmountSat: '0', terms: '',
};

function CampaignForm({
  initial, existing, onPublished, onCancel,
}: {
  initial: CampaignFormValues;
  existing?: Campaign;
  onPublished: () => void;
  onCancel: () => void;
}) {
  const { publish } = useNostrPublish();
  const { user } = useCurrentUser();
  const [v, setV] = useState<CampaignFormValues>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const set = <K extends keyof CampaignFormValues>(k: K, val: CampaignFormValues[K]) =>
    setV(prev => ({ ...prev, [k]: val }));

  const decimalOk = (s: string) => /^\d+(\.\d+)?$/.test(s.trim());

  const submit = useCallback(async () => {
    setErr(null);
    if (!user?.pubkey) { setErr('Please log in first.'); return; }
    if (!v.title.trim()) { setErr('Give the campaign a name.'); return; }
    if (!decimalOk(v.rewardAmount)) { setErr('Reward must be a decimal amount, e.g. 10.00'); return; }
    if (!decimalOk(v.budgetAmount)) { setErr('Budget must be a decimal amount, e.g. 500.00'); return; }
    if ((v.verify === 'auto' || v.verify === 'hybrid') && !v.paymentAddress.trim()) {
      setErr('Auto / hybrid verification needs the BCH address customers pay.');
      return;
    }
    if (!/^\d+$/.test(v.minAmountSat.trim())) { setErr('Minimum purchase must be an integer in satoshis.'); return; }

    const snapshot: CampaignSnapshot = {
      action: 'purchase',
      status: existing?.status ?? 'active',
      title: v.title.trim(),
      description: v.description.trim(),
      reward: { currency: v.currency, amount: v.rewardAmount.trim() },
      budget: { currency: v.currency, amount: v.budgetAmount.trim() },
      verify: v.verify,
      payment_target: { address: v.paymentAddress.trim(), min_amount_sat: v.minAmountSat.trim() },
      rate_policy: { quote_ttl_sec: 300 },
      terms: v.terms.trim(),
    };

    setBusy(true);
    try {
      const dTag = existing?.dTag ?? `bchnostr/mission/${generateReferralCode()}`;
      const nextRevision = existing ? existing.revision + 1 : 0;

      // 1. Publish the immutable 8808 revision snapshot FIRST, so the 38801 we
      //    then publish can reference a durable snapshot (NIP.md §2). Revision 0
      //    at creation has no predecessor.
      const prevRevisionId = existing?.latestRevisionId ?? null;
      const changed = existing ? ['title', 'description', 'reward', 'budget', 'verify', 'payment_target', 'terms'] : [];
      const revTmpl = buildRevisionEvent(
        user.pubkey, dTag, nextRevision, nextRevision >= 1 ? prevRevisionId : null,
        changed, existing ? 'Edited campaign' : 'Created campaign', snapshot,
      );
      const now = Math.floor(Date.now() / 1000);
      const revSigned = await publish({ ...revTmpl, created_at: now });

      // 2. Publish the addressable 38801 current state pointing at that revision.
      const campTmpl = buildCampaignEvent({
        dTag, snapshot, revision: nextRevision, latestRevisionId: revSigned.id,
      });
      await publish({ ...campTmpl, created_at: now + 1 });

      onPublished();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to publish campaign.');
    } finally {
      setBusy(false);
    }
  }, [user, v, existing, publish, onPublished]);

  return (
    <div className="glass-card rounded-2xl p-6 border border-border/60 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-bold text-lg">{existing ? 'Edit campaign' : 'New campaign'}</h3>
        <button onClick={onCancel} className="p-1.5 rounded-lg hover:bg-muted" aria-label="Cancel">
          <X className="w-5 h-5" />
        </button>
      </div>

      <Field label="Campaign name">
        <input className={inputCls} value={v.title} onChange={e => set('title', e.target.value)}
          placeholder="Refer a friend, get rewarded" />
      </Field>
      <Field label="Description">
        <textarea className={inputCls} rows={3} value={v.description}
          onChange={e => set('description', e.target.value)}
          placeholder="What qualifies, and what the referrer earns." />
      </Field>

      <div className="grid grid-cols-3 gap-3">
        <Field label="Reward (fiat)">
          <input className={inputCls} value={v.rewardAmount} onChange={e => set('rewardAmount', e.target.value)} placeholder="10.00" inputMode="decimal" />
        </Field>
        <Field label="Budget (fiat)">
          <input className={inputCls} value={v.budgetAmount} onChange={e => set('budgetAmount', e.target.value)} placeholder="500.00" inputMode="decimal" />
        </Field>
        <Field label="Currency">
          <input className={inputCls} value={v.currency} onChange={e => set('currency', e.target.value.toUpperCase())} placeholder="USD" />
        </Field>
      </div>

      <Field label="Verification method">
        <div className="flex gap-2">
          {(['manual', 'auto', 'hybrid'] as VerifyMode[]).map(m => (
            <button key={m} onClick={() => set('verify', m)}
              className={`flex-1 py-2 rounded-lg text-sm font-semibold capitalize border ${
                v.verify === m ? 'bg-primary text-primary-foreground border-primary' : 'border-border hover:bg-muted'
              }`}>
              {m}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground mt-1.5">
          {v.verify === 'manual' && 'You confirm each qualifying purchase yourself (in-store / off-chain).'}
          {v.verify === 'auto' && 'Each conversion must cite an on-chain BCH payment the app verifies independently.'}
          {v.verify === 'hybrid' && 'Choose per conversion: auto when there is on-chain evidence, manual otherwise.'}
        </p>
      </Field>

      {(v.verify === 'auto' || v.verify === 'hybrid') && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="BCH address customers pay">
            <input className={inputCls} value={v.paymentAddress} onChange={e => set('paymentAddress', e.target.value)} placeholder="bitcoincash:q..." />
          </Field>
          <Field label="Min qualifying purchase (sats)">
            <input className={inputCls} value={v.minAmountSat} onChange={e => set('minAmountSat', e.target.value)} placeholder="50000" inputMode="numeric" />
          </Field>
        </div>
      )}

      <Field label="Terms (optional)">
        <input className={inputCls} value={v.terms} onChange={e => set('terms', e.target.value)} placeholder="One reward per customer" />
      </Field>

      <div className="rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400 text-xs p-3 flex gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
        <span>
          Your budget is a <strong>stated commitment</strong>, not escrow. No funds are locked or held by
          anyone. You pay referrers directly in BCH, with your explicit approval, when you choose to.
        </span>
      </div>

      {err && <p className="text-sm text-red-500">{err}</p>}

      <button onClick={submit} disabled={busy}
        className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-bold flex items-center justify-center gap-2 disabled:opacity-60">
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Megaphone className="w-4 h-4" />}
        {existing ? 'Publish changes' : 'Launch campaign'}
      </button>
    </div>
  );
}

const inputCls = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40';
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-muted-foreground">{label}</span>
      <div className="mt-1">{children}</div>
    </label>
  );
}

// ── Main page ─────────────────────────────────────────────────────────

export default function MissionsPage() {
  const { user } = useCurrentUser();
  const [tab, setTab] = useState<Tab>('browse');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Campaign | null>(null);

  const { campaigns: active, loading: browsing } = useCampaigns({ onlyActive: true });
  const { campaigns: mine, loading: loadingMine, refetch: refetchMine } = useMerchantCampaigns(user?.pubkey);
  const { referrals: myReferrals } = useMyReferrals(user?.pubkey);
  const { business } = useBusinessProfile(user?.pubkey);

  const startEdit = (c: Campaign) => {
    setEditing(c);
    setShowForm(true);
    setTab('merchant');
  };

  const formInitial: CampaignFormValues = useMemo(() => {
    if (!editing) return EMPTY_FORM;
    return {
      title: editing.title, description: editing.description,
      rewardAmount: editing.reward.amount, budgetAmount: editing.budget.amount,
      currency: editing.reward.currency, verify: editing.verify,
      paymentAddress: editing.payment_target.address, minAmountSat: editing.payment_target.min_amount_sat,
      terms: editing.terms,
    };
  }, [editing]);

  return (
    <div className="max-w-3xl mx-auto px-4 py-6">
      <header className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
          <Target className="w-6 h-6 text-primary" />
        </div>
        <div>
          <h1 className="text-2xl font-extrabold flex items-center gap-2">
            BCH Missions <BCHLogo size={22} />
          </h1>
          <p className="text-sm text-muted-foreground">Refer, convert, and get rewarded in Bitcoin Cash.</p>
        </div>
      </header>

      <div className="flex gap-1 mb-6 bg-muted/50 p-1 rounded-xl">
        {([['browse', 'Browse'], ['mine', 'My referrals'], ['merchant', 'For merchants']] as [Tab, string][]).map(([t, label]) => (
          <button key={t} onClick={() => { setTab(t); setShowForm(false); setEditing(null); }}
            className={`flex-1 py-2 rounded-lg text-sm font-semibold ${
              tab === t ? 'bg-card shadow-sm' : 'text-muted-foreground'
            }`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'browse' && (
        <section className="space-y-4">
          {browsing && <Centered><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></Centered>}
          {!browsing && active.length === 0 && (
            <Empty icon={<Megaphone className="w-8 h-8" />} title="No active campaigns yet"
              body="Be the first — merchants can launch a referral campaign from the “For merchants” tab." />
          )}
          {active.map(c => <CampaignCard key={c.eventId} c={c} />)}
        </section>
      )}

      {tab === 'mine' && (
        <section className="space-y-4">
          {!user && <Empty icon={<Users className="w-8 h-8" />} title="Log in to see your referrals"
            body="Join a campaign to generate your unique referral link." />}
          {user && myReferrals.length === 0 && (
            <Empty icon={<Share2 className="w-8 h-8" />} title="No referrals yet"
              body="Open a campaign and tap “Join & get my link” to start referring." />
          )}
          {myReferrals.map(r => {
            const href = `/missions/${nip19.npubEncode(r.merchantPubkey)}/${encodeURIComponent(r.campaignCoord.split(':').slice(2).join(':'))}`;
            return (
              <Link key={r.eventId} to={href} className="block glass-card rounded-xl p-4 border border-border/60">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm">code: {r.code.slice(0, 12)}…</span>
                  <Tag className="w-4 h-4 text-muted-foreground" />
                </div>
                <p className="text-xs text-muted-foreground mt-1 truncate">campaign {r.campaignCoord}</p>
              </Link>
            );
          })}
        </section>
      )}

      {tab === 'merchant' && (
        <section className="space-y-4">
          {!user && <Empty icon={<Store className="w-8 h-8" />} title="Log in to run campaigns"
            body="You can launch a BCH Missions campaign from your account." />}

          {user && !showForm && (
            <>
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-bold">Your campaigns</h2>
                  {business?.name
                    ? <p className="text-xs text-muted-foreground">Merchant profile: {business.name}</p>
                    : <p className="text-xs text-muted-foreground">Tip: set up a business profile in Merchants for a richer listing.</p>}
                </div>
                <button onClick={() => { setEditing(null); setShowForm(true); }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold">
                  <Plus className="w-4 h-4" /> New
                </button>
              </div>
              {loadingMine && <Centered><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></Centered>}
              {!loadingMine && mine.length === 0 && (
                <Empty icon={<Megaphone className="w-8 h-8" />} title="No campaigns yet"
                  body="Create your first referral campaign — set a reward, a budget, and how conversions are verified." />
              )}
              {mine.map(c => (
                <div key={c.eventId} className="glass-card rounded-xl p-4 border border-border/60">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="font-bold truncate">{c.title}</h3>
                      <p className="text-xs text-muted-foreground">
                        reward {c.reward.amount} {c.reward.currency} · rev {c.revision} · {c.status}
                      </p>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <Link to={campaignHref(c)} className="text-sm font-semibold text-primary">Manage</Link>
                      <button onClick={() => startEdit(c)} className="text-sm font-semibold text-muted-foreground">Edit</button>
                    </div>
                  </div>
                </div>
              ))}
            </>
          )}

          {user && showForm && (
            <CampaignForm
              initial={formInitial}
              existing={editing ?? undefined}
              onPublished={() => { setShowForm(false); setEditing(null); refetchMine(); }}
              onCancel={() => { setShowForm(false); setEditing(null); }}
            />
          )}
        </section>
      )}

      <p className="mt-10 text-center text-xs text-muted-foreground">
        BCH Missions is an open Nostr protocol. Vibed with{' '}
        <a href="https://shakespeare.diy" target="_blank" rel="noopener noreferrer" className="underline">Shakespeare</a>.
      </p>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex justify-center py-10">{children}</div>;
}

function Empty({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className="text-center py-12 px-6">
      <div className="w-16 h-16 rounded-2xl bg-muted/60 flex items-center justify-center mx-auto text-muted-foreground mb-4">
        {icon}
      </div>
      <h3 className="font-bold">{title}</h3>
      <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">{body}</p>
    </div>
  );
}
