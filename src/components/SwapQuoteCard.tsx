// ── SwapQuoteCard ────────────────────────────────────────────────
//
// Shows a live executable Cauldron route-quote for buying a CashToken with
// BCH. When the user has an unlocked in-app wallet with BCH, it offers an
// IN-APP swap (local signing, min-output/slippage guard, verify-before-
// broadcast — see lib/cauldronExecute.ts). Otherwise it falls back to a
// one-tap hand-off to Cauldron's own frontend. Funds are always self-
// custodied; keys never leave the browser.

import { useState, useEffect, useMemo } from 'react';
import { ArrowUpRight, Loader2, Info, ShieldCheck, Check, X } from 'lucide-react';
import {
  fetchPoolsForToken, estimateUsdToToken, cauldronSwapUrl, formatPricePerToken,
  type CauldronPool,
} from '../lib/cauldron';
import { useCauldronRoute } from '../hooks/useCauldronRoute';
import { useCauldronSellRoute } from '../hooks/useCauldronSellRoute';
import { useCauldronSwap } from '../hooks/useCauldronSwap';
import { swapFeeSats } from '../lib/cauldronExecute';
import { getBCHPrice } from '../hooks/useBCHPrice';

interface SwapQuoteCardProps {
  tokenId: string;
  symbol: string;
  decimals: number;
  priceUsd: number | null;
  iconUrl?: string;
  /** Default USD amount to quote. */
  defaultUsd?: number;
  /** Compact variant for tight spaces (e.g. the tip picker nudge). */
  compact?: boolean;
}

const USD_PRESETS = [1, 5, 10, 25];

export default function SwapQuoteCard({
  tokenId, symbol, decimals, priceUsd, iconUrl, defaultUsd = 5, compact = false,
}: SwapQuoteCardProps) {
  const [pools, setPools] = useState<CauldronPool[]>([]);
  const [loading, setLoading] = useState(true);
  const [usd, setUsd] = useState<number>(defaultUsd);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchPoolsForToken(tokenId)
      .then(p => { if (alive) { setPools(p); setLoading(false); } })
      .catch(() => { if (alive) { setPools([]); setLoading(false); } });
    return () => { alive = false; };
  }, [tokenId]);

  const bchPrice = getBCHPrice();

  // Fast local spot ESTIMATE (deepest pool, flat fee) — used as an instant
  // fallback while the executable route loads, and if the router fails.
  const estimate = useMemo(() => {
    if (!bchPrice) return null;
    return estimateUsdToToken(usd, bchPrice, pools, decimals);
  }, [usd, bchPrice, pools, decimals]);

  // Real EXECUTABLE route (CashLab best-rate across all pools). Read-only —
  // this is the exact output a swap would produce, not a single-pool guess.
  const { quote: route, loading: routeLoading } = useCauldronRoute(tokenId, usd, bchPrice, decimals);

  const swapUrl = cauldronSwapUrl(tokenId);

  // Prefer the executable route; fall back to the estimate until it resolves.
  const outWhole = route ? route.outWhole
    : (estimate && !estimate.insufficient ? estimate.outWhole : null);
  const isRoute = !!route;

  const outStr = outWhole != null
    ? outWhole.toLocaleString(undefined, { maximumFractionDigits: decimals === 0 ? 0 : Math.min(decimals, 4) })
    : null;

  // Price impact only comes from the spot estimate; keep showing it as a hint.
  const impactPct = estimate ? estimate.priceImpact * 100 : 0;
  const highImpact = impactPct >= 5;

  // ── In-app swap (Phase 3/4) ────────────────────────────────────
  const swap = useCauldronSwap();
  const [confirming, setConfirming] = useState(false);
  const SLIPPAGE = 0.01; // 1% default tolerance

  // Buy (BCH→token) vs Sell (token→BCH).
  const [mode, setMode] = useState<'buy' | 'sell'>('buy');
  const factor = 10 ** Math.max(0, Math.floor(decimals));
  const heldBase = swap.tokenBalanceBase(tokenId);
  const heldWhole = Number(heldBase) / factor;
  const hasHeld = heldBase > BigInt(0);
  const [sellPct, setSellPct] = useState(100);
  const sellWhole = hasHeld ? (heldWhole * sellPct) / 100 : 0;
  const { quote: sellRoute, loading: sellLoading } = useCauldronSellRoute(
    mode === 'sell' ? tokenId : undefined, sellWhole, decimals,
  );

  // ── BUY display ──
  const canBuyInApp = mode === 'buy' && isRoute && !!route && swap.canSwap;
  const minOutWhole = route ? route.outWhole * (1 - SLIPPAGE) : 0;
  const minOutStr = minOutWhole.toLocaleString(undefined, {
    maximumFractionDigits: decimals === 0 ? 0 : Math.min(decimals, 4),
  });
  const buyFeeSats = route ? swapFeeSats(route.inputSats) : 0;
  const feeUsd = buyFeeSats > 0 && bchPrice ? (buyFeeSats / 1e8) * bchPrice : 0;

  // ── SELL display ──
  const canSellInApp = mode === 'sell' && !!sellRoute && hasHeld && swap.walletReady;
  const sellOutBch = sellRoute ? sellRoute.outSats / 1e8 : 0;
  const sellOutUsd = sellOutBch > 0 && bchPrice ? sellOutBch * bchPrice : 0;
  const sellFeeSats = sellRoute ? swapFeeSats(sellRoute.outSats) : 0;
  const minBchOut = sellRoute ? ((sellRoute.outSats - sellFeeSats) * (1 - SLIPPAGE)) / 1e8 : 0;
  const heldStr = heldWhole.toLocaleString(undefined, {
    maximumFractionDigits: decimals === 0 ? 0 : Math.min(decimals, 4),
  });

  const sellOutStr = sellOutUsd > 0
    ? (sellOutUsd < 0.01 ? '<$0.01' : `$${sellOutUsd.toFixed(2)}`)
    : `${sellOutBch.toFixed(6)} BCH`;

  return (
    <div className={`rounded-xl border border-border bg-muted/30 ${compact ? 'p-2.5' : 'p-3'} space-y-2`}>
      <div className="flex items-center gap-2">
        {iconUrl && <img src={iconUrl} alt="" className="w-4 h-4 rounded-full" loading="lazy" />}
        <span className={`font-semibold ${compact ? 'text-xs' : 'text-sm'}`}>
          {mode === 'buy' ? `Get ${symbol}` : `Sell ${symbol}`}
        </span>
        {priceUsd != null && (
          <span className="text-[10px] text-muted-foreground ml-auto font-mono">
            {formatPricePerToken(priceUsd)}
          </span>
        )}
      </div>

      {/* Buy/Sell toggle — only when the wallet holds this token */}
      {hasHeld && swap.walletReady && swap.phase !== 'done' && (
        <div className="flex gap-1 p-0.5 rounded-lg bg-background">
          {(['buy', 'sell'] as const).map(m => (
            <button
              key={m}
              onClick={() => { setMode(m); setConfirming(false); swap.reset(); }}
              className={`flex-1 py-1 rounded-md text-[11px] font-semibold capitalize transition-colors ${
                mode === m ? 'bg-emerald-500 text-white' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      )}

      {mode === 'buy' ? (
        <>
          {/* USD amount presets */}
          <div className="flex gap-1">
            {USD_PRESETS.map(v => (
              <button
                key={v}
                onClick={() => setUsd(v)}
                className={`flex-1 py-1 rounded-md text-[11px] font-semibold font-mono transition-colors ${
                  usd === v ? 'bg-emerald-500 text-white' : 'bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                ${v}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">You'd get {isRoute ? '' : '≈'}</span>
            <span className="font-mono font-semibold text-foreground flex items-center gap-1">
              {(loading || routeLoading) && outStr == null
                ? <Loader2 className="w-3.5 h-3.5 animate-spin inline" />
                : !bchPrice ? '—'
                : outStr ? `${outStr} ${symbol}` : 'No liquidity'}
              {routeLoading && outStr != null && <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />}
            </span>
          </div>

          {isRoute && route.poolCount > 1 && (
            <p className="text-[9px] text-muted-foreground leading-tight">
              Best rate routed across {route.poolCount} pools.
            </p>
          )}
          {!isRoute && estimate && !estimate.insufficient && highImpact && (
            <p className="text-[10px] text-amber-500 flex items-start gap-1 leading-tight">
              <Info className="w-3 h-3 shrink-0 mt-px" />
              High price impact (~{impactPct.toFixed(0)}%) — try a smaller amount.
            </p>
          )}
          <p className="text-[9px] text-muted-foreground leading-tight">
            {isRoute
              ? 'Live route via Cauldron pools. Final amount confirmed when you swap.'
              : 'Estimate only. The exact rate is set when you swap on Cauldron.'}
          </p>
        </>
      ) : (
        <>
          {/* Sell: percent-of-holdings presets */}
          <div className="flex items-center justify-between text-[10px] text-muted-foreground">
            <span>Balance</span>
            <span className="font-mono">{heldStr} {symbol}</span>
          </div>
          <div className="flex gap-1">
            {[25, 50, 100].map(p => (
              <button
                key={p}
                onClick={() => setSellPct(p)}
                className={`flex-1 py-1 rounded-md text-[11px] font-semibold font-mono transition-colors ${
                  sellPct === p ? 'bg-emerald-500 text-white' : 'bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                {p === 100 ? 'Max' : `${p}%`}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">You'd get</span>
            <span className="font-mono font-semibold text-foreground flex items-center gap-1">
              {sellLoading && !sellRoute
                ? <Loader2 className="w-3.5 h-3.5 animate-spin inline" />
                : sellRoute ? sellOutStr : 'No liquidity'}
            </span>
          </div>
          {sellRoute && sellRoute.poolCount > 1 && (
            <p className="text-[9px] text-muted-foreground leading-tight">
              Best rate routed across {sellRoute.poolCount} pools.
            </p>
          )}
          <p className="text-[9px] text-muted-foreground leading-tight">
            Live route via Cauldron pools. Final amount confirmed when you sell.
          </p>
        </>
      )}

      {/* ── Action ─────────────────────────────────────────────── */}
      {swap.phase === 'done' ? (
        <div className="space-y-1.5">
          <p className="text-xs text-emerald-500 font-semibold flex items-center gap-1.5">
            <Check className="w-4 h-4" /> {mode === 'buy' ? 'Swap' : 'Sale'} complete
          </p>
          {swap.txid && (
            <a
              href={`https://bchexplorer.cash/tx/${swap.txid}`}
              target="_blank" rel="noopener noreferrer"
              className="no-navigate text-[10px] text-muted-foreground hover:text-primary flex items-center gap-1"
            >
              tx {swap.txid.slice(0, 10)}… <ArrowUpRight className="w-3 h-3" />
            </a>
          )}
          <button
            onClick={() => { swap.reset(); setConfirming(false); }}
            className="no-navigate text-[11px] text-primary hover:underline"
          >
            Done
          </button>
        </div>
      ) : (canBuyInApp || canSellInApp) && confirming ? (
        <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-muted-foreground">Minimum received</span>
            <span className="font-mono font-semibold">
              {mode === 'buy'
                ? `${minOutStr} ${symbol}`
                : `${minBchOut.toFixed(6)} BCH`}
            </span>
          </div>
          {(mode === 'buy' ? buyFeeSats : sellFeeSats) > 0 && (
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">BCHNostr fee (1%)</span>
              <span className="font-mono text-muted-foreground">
                {mode === 'buy'
                  ? (feeUsd > 0 ? (feeUsd < 0.01 ? '<$0.01' : `$${feeUsd.toFixed(2)}`) : `${buyFeeSats} sats`)
                  : `${sellFeeSats} sats`}
              </span>
            </div>
          )}
          <p className="text-[9px] text-muted-foreground leading-tight flex items-start gap-1">
            <ShieldCheck className="w-3 h-3 shrink-0 mt-px text-emerald-500" />
            Signed in your browser, verified before broadcast, and cancelled if the
            price moves below the minimum ({(SLIPPAGE * 100).toFixed(0)}% slippage).
          </p>
          {swap.error && (
            <p className="text-[10px] text-red-500 leading-tight">{swap.error}</p>
          )}
          <div className="flex gap-1.5">
            <button
              disabled={swap.phase === 'executing'}
              onClick={() => mode === 'buy'
                ? swap.swap(tokenId, route!.outWhole, decimals, SLIPPAGE)
                : swap.sell(tokenId, sellWhole, decimals, SLIPPAGE)}
              className="no-navigate flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-emerald-500 text-white text-xs font-semibold hover:bg-emerald-600 disabled:opacity-60 transition-colors"
            >
              {swap.phase === 'executing'
                ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> {mode === 'buy' ? 'Swapping…' : 'Selling…'}</>
                : <>Confirm {mode}</>}
            </button>
            <button
              disabled={swap.phase === 'executing'}
              onClick={() => { setConfirming(false); swap.reset(); }}
              className="no-navigate px-3 py-2 rounded-lg border border-border text-xs hover:bg-muted disabled:opacity-60 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ) : (canBuyInApp || canSellInApp) ? (
        <div className="space-y-1.5">
          <button
            onClick={() => { swap.reset(); setConfirming(true); }}
            className="no-navigate flex items-center justify-center gap-1.5 w-full py-2 rounded-lg bg-emerald-500 text-white text-xs font-semibold hover:bg-emerald-600 transition-colors"
          >
            {mode === 'buy' ? `Buy ${symbol} with BCH` : `Sell ${symbol} for BCH`}
          </button>
          <a
            href={swapUrl} target="_blank" rel="noopener noreferrer"
            className="no-navigate flex items-center justify-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
          >
            or use Cauldron <ArrowUpRight className="w-3 h-3" />
          </a>
        </div>
      ) : (
        <a
          href={swapUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="no-navigate flex items-center justify-center gap-1.5 w-full py-2 rounded-lg bg-emerald-500 text-white text-xs font-semibold hover:bg-emerald-600 transition-colors"
        >
          Swap on Cauldron <ArrowUpRight className="w-3.5 h-3.5" />
        </a>
      )}
    </div>
  );
}
