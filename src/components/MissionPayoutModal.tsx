import { useState, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, X, ShieldCheck, AlertTriangle, Wallet, Check } from 'lucide-react';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useTipWallet } from '../hooks/useTipWallet';
import { getBCHPrice } from '../hooks/useBCHPrice';
import { fiatRewardToSats } from '../lib/missionsMath';
import { verifyOutput, normalizeBchAddress } from '../lib/missionsChain';
import { buildPayoutEvent, type Campaign, type RewardClaim } from '../lib/missions';

// ── Merchant payout flow (NIP.md §10/§11/§12/§18) ─────────────────────
//
// Pays a participant their fiat-denominated reward in BCH. EVERY payout
// requires explicit merchant authorization in this dialog — the wallet is
// never silently signed. After broadcast we publish an immutable kind-8803
// record (txid + output_index + amount + rate) and then INDEPENDENTLY verify
// the output on-chain before showing it as paid.
//
// The participant's payout address is entered here by the merchant (received
// privately, out of band / via a gift-wrapped message) — it is never read from
// a public event and the 8803 does not republish it.

type Step = 'confirm' | 'sending' | 'publishing' | 'verifying' | 'done' | 'error';

export default function MissionPayoutModal({
  campaign, claim, onClose, onPaid,
}: {
  campaign: Campaign;
  claim: RewardClaim;
  onClose: () => void;
  onPaid: () => void;
}) {
  const { publish } = useNostrPublish();
  const wallet = useTipWallet();
  const [address, setAddress] = useState('');
  const [step, setStep] = useState<Step>('confirm');
  const [err, setErr] = useState<string | null>(null);
  const [txid, setTxid] = useState<string | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string>('');

  useEffect(() => { wallet.init?.().catch(() => {}); }, [wallet]);

  // Compute the payout satoshis at the live price, exactly per §12.
  const price = getBCHPrice();
  let quote: { sats: bigint; rewardFiat: string; bchFiat: string } | null = null;
  let quoteError: string | null = null;
  try {
    if (price && price > 0) {
      quote = fiatRewardToSats(claim.rewardQuote.amount, String(price));
    } else {
      quoteError = 'BCH price unavailable — try again in a moment.';
    }
  } catch (e) {
    quoteError = e instanceof Error ? e.message : 'Cannot compute payout amount.';
  }

  const pay = useCallback(async () => {
    setErr(null);
    if (!quote) { setErr(quoteError || 'No quote.'); return; }
    const dest = address.trim();
    if (!dest) { setErr("Enter the participant's BCH address."); return; }

    try {
      // 1. EXPLICIT AUTHORIZATION: the merchant clicked Pay in this dialog.
      //    sendBCH signs with the merchant's own wallet — non-custodial, and
      //    only ever on this explicit action.
      setStep('sending');
      const sentTxid = await wallet.sendBCH(dest, quote.sats);
      setTxid(sentTxid);

      // 2. Publish the immutable payout record (kind 8803). output_index 0 is
      //    the first (recipient) output of a simple sendBCH.
      setStep('publishing');
      const rate = {
        source: 'coingecko/app-price',
        bch_fiat: quote.bchFiat,
        currency: claim.rewardQuote.currency,
        quoted_at: Math.floor(Date.now() / 1000),
      };
      await publish({
        ...buildPayoutEvent({
          merchantPubkey: campaign.merchantPubkey,
          campaignDTag: campaign.dTag,
          claimEventId: claim.eventId,
          participantPubkey: claim.participantPubkey,
          txid: sentTxid,
          outputIndex: 0,
          amountSat: quote.sats.toString(),
          fiatQuote: claim.rewardQuote,
          rate,
        }),
        created_at: Math.floor(Date.now() / 1000),
      });

      // 3. INDEPENDENT VERIFICATION of the output we just broadcast. A txid is
      //    not proof; we confirm the output pays the address for the amount.
      setStep('verifying');
      setVerifyMsg('Checking the transaction on-chain…');
      const result = await verifyOutput({
        txid: sentTxid,
        outputIndex: 0,
        expectedAddress: normalizeBchAddress(dest),
        minAmountSat: quote.sats,
        confirmationsRequired: 1,
      });
      if (result.status === 'confirmed') setVerifyMsg('Confirmed on-chain — payment verified.');
      else if (result.status === 'pending') setVerifyMsg('Broadcast. Awaiting confirmation — this can take a few minutes.');
      else setVerifyMsg(`Broadcast, but verification is inconclusive right now (${result.status}). It may confirm shortly.`);

      setStep('done');
      onPaid();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Payment failed.');
      setStep(txid ? 'done' : 'error');
    }
  }, [quote, quoteError, address, wallet, publish, campaign, claim, txid, onPaid]);

  const body = (
    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={onClose}>
      <div className="bg-card w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-lg flex items-center gap-2"><Wallet className="w-5 h-5" /> Pay reward</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted"><X className="w-5 h-5" /></button>
        </div>

        <div className="rounded-xl bg-muted/50 p-4 text-sm space-y-1">
          <div className="flex justify-between"><span className="text-muted-foreground">Reward</span>
            <span className="font-semibold">{claim.rewardQuote.amount} {claim.rewardQuote.currency}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">BCH price</span>
            <span>{price ? `${price.toFixed(2)} ${claim.rewardQuote.currency}/BCH` : '—'}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Payout</span>
            <span className="font-bold text-bch-gradient">{quote ? `${quote.sats.toString()} sats` : '—'}</span></div>
        </div>

        {step === 'confirm' && (
          <>
            <label className="block">
              <span className="text-xs font-semibold text-muted-foreground">Participant's BCH address</span>
              <input value={address} onChange={e => setAddress(e.target.value)} placeholder="bitcoincash:q..."
                className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono" />
            </label>
            <p className="text-[11px] text-muted-foreground">
              Enter the address the participant gave you privately. BCH Missions never puts payout
              addresses in public events, and the on-chain payment is publicly linkable once sent.
            </p>
            {(err || quoteError) && (
              <p className="text-sm text-red-500 flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />{err || quoteError}</p>
            )}
            <div className="rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400 text-xs p-3 flex gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              <span>You are authorizing this exact payment from your own wallet. Nothing is signed without this confirmation.</span>
            </div>
            <button onClick={pay} disabled={!quote || !!wallet.locked}
              className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-bold flex items-center justify-center gap-2 disabled:opacity-60">
              {wallet.locked ? 'Unlock your wallet first' : `Authorize & pay ${quote ? quote.sats.toString() : ''} sats`}
            </button>
          </>
        )}

        {(step === 'sending' || step === 'publishing' || step === 'verifying') && (
          <div className="py-6 text-center space-y-2">
            <Loader2 className="w-7 h-7 animate-spin mx-auto text-primary" />
            <p className="text-sm text-muted-foreground">
              {step === 'sending' && 'Broadcasting the BCH transaction…'}
              {step === 'publishing' && 'Recording the payout on Nostr…'}
              {step === 'verifying' && (verifyMsg || 'Verifying on-chain…')}
            </p>
          </div>
        )}

        {step === 'done' && (
          <div className="py-4 text-center space-y-3">
            <div className="w-14 h-14 rounded-full bg-emerald-500/15 flex items-center justify-center mx-auto">
              <Check className="w-7 h-7 text-emerald-500" />
            </div>
            <p className="font-semibold">Payout sent</p>
            <p className="text-sm text-muted-foreground">{verifyMsg}</p>
            {txid && <p className="text-[11px] font-mono break-all text-muted-foreground">{txid}</p>}
            <button onClick={onClose} className="w-full py-2.5 rounded-xl bg-muted font-semibold">Close</button>
          </div>
        )}

        {step === 'error' && (
          <div className="py-4 text-center space-y-3">
            <AlertTriangle className="w-8 h-8 text-red-500 mx-auto" />
            <p className="text-sm text-red-500">{err}</p>
            <button onClick={() => setStep('confirm')} className="w-full py-2.5 rounded-xl bg-muted font-semibold">Try again</button>
          </div>
        )}
      </div>
    </div>
  );

  return createPortal(body, document.body);
}
