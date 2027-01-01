// ── Cauldron executable route (Phase 1) ──────────────────────────
//
// Turns the read-only constant-product ESTIMATE (lib/cauldron.ts) into a
// real, EXECUTABLE quote by running Cauldron's own routing algorithm
// (@cashlab/cauldron, ISC) across all live pools — the same maths an actual
// swap would use, including multi-pool best-rate splitting and the real
// per-pool fee.
//
// SECURITY / SCOPE: this module is READ-ONLY. It fetches public pool data
// and computes a trade route + its satoshi cost. It NEVER accesses the
// user's wallet, keys, or UTXOs, NEVER signs, and NEVER broadcasts. Building
// and signing the actual transaction is Phase 2/3 and lives elsewhere. The
// Cauldron libraries are loaded lazily from esm.sh (same mechanism as
// mainnet-js) so they add nothing to the initial bundle.
//
// Verified feasible in the Phase 0 spike:
//   constructTradeBestRateForTargetDemand(supply, demand, amount, pools, txfee_per_byte)
// requires the pool OUTPOINT (txid + tx_pos) and owner PKH, all of which the
// Riften indexer's /pool/active returns.

import { fetchPoolsForToken, type CauldronPool } from './cauldron';

const SATS_PER_BCH = 1e8;

// esm.sh — pinned, target=esnext (matches the app's mainnet-js loader).
const LIBAUTH_URL = 'https://esm.sh/@bitauth/libauth@3.1.0-next.3?target=esnext';
const CASHLAB_CAULDRON_URL = 'https://esm.sh/@cashlab/cauldron@1.0.3?target=esnext';

// Lazy singletons so the libs load once, on first quote.
let _libauth: any = null;
let _cauldron: any = null;
let _exlab: any = null;

async function loadExchangeLab(): Promise<{ la: any; exlab: any }> {
  if (!_libauth) _libauth = await import(/* @vite-ignore */ LIBAUTH_URL);
  if (!_cauldron) _cauldron = await import(/* @vite-ignore */ CASHLAB_CAULDRON_URL);
  if (!_exlab) {
    const ExchangeLab = _cauldron.cauldron?.ExchangeLab || _cauldron.ExchangeLab;
    if (typeof ExchangeLab !== 'function') throw new Error('cashlab ExchangeLab unavailable');
    _exlab = new ExchangeLab();
  }
  return { la: _libauth, exlab: _exlab };
}

export interface CauldronRouteQuote {
  /** The token being bought. */
  tokenId: string;
  /** Token output, in BASE units. */
  outTokenBase: number;
  /** Token output, in whole tokens (scaled by decimals). */
  outWhole: number;
  /** BCH input actually required, in satoshis (includes the AMM cost, not miner fee). */
  inputSats: number;
  /** Effective price, sats per whole token. */
  satsPerToken: number;
  /** How many distinct pools the trade routes through. */
  poolCount: number;
  /** Estimated network fee for the trade tx, in sats (from the router). */
  txFeeSats: number;
}

export interface CauldronSellQuote {
  tokenId: string;
  /** Tokens sold, in BASE units. */
  inTokenBase: number;
  /** Tokens sold, whole. */
  inWhole: number;
  /** BCH received, in satoshis (before the BCHNostr fee & miner fee). */
  outSats: number;
  /** Effective price, sats per whole token. */
  satsPerToken: number;
  poolCount: number;
  txFeeSats: number;
}

/** Convert an indexer pool record into a CashLab PoolV0 (strict bigint). */
function toPoolV0(la: any, exlab: any, p: CauldronPool, tokenId: string): unknown | null {
  if (!/^[0-9a-f]{40}$/i.test(p.ownerPkh)) return null;
  if (!/^[0-9a-f]{64}$/i.test(p.txid)) return null;
  if (p.sats <= 0 || p.tokens <= 0) return null;
  const withdraw_pubkey_hash = la.hexToBin(p.ownerPkh);
  const locking_bytecode = exlab.generatePoolV0LockingBytecode({ withdraw_pubkey_hash });
  return {
    version: '0',
    parameters: { withdraw_pubkey_hash },
    outpoint: { index: p.txPos, txhash: la.hexToBin(p.txid) },
    output: {
      locking_bytecode,
      token: { amount: BigInt(Math.floor(p.tokens)), token_id: tokenId },
      amount: BigInt(Math.floor(p.sats)),
    },
  };
}

/** Build the CashLab PoolV0 input set from indexer pools (pure, no network). */
async function buildInputPools(tokenId: string, pools: CauldronPool[]): Promise<{ input_pools: object[]; exlab: any; native: string } | null> {
  const { la, exlab } = await loadExchangeLab();
  const input_pools = pools
    .map(p => toPoolV0(la, exlab, p, tokenId))
    .filter((p): p is object => p !== null);
  if (!input_pools.length) return null;
  return { input_pools, exlab, native: _cauldron.NATIVE_BCH_TOKEN_ID ?? 'BCH' };
}

/** Run one best-rate route for a given whole-token demand against prepared
 *  pools. Pure + synchronous-ish (no network). Returns null on no route. */
function routeForDemand(
  ctx: { input_pools: object[]; exlab: any; native: string },
  tokenId: string,
  demandWhole: number,
  decimals: number,
  txFeePerByte: number,
): CauldronRouteQuote | null {
  if (demandWhole <= 0) return null;
  const factor = 10 ** Math.max(0, Math.floor(decimals));
  const demandBase = BigInt(Math.max(1, Math.floor(demandWhole * factor)));

  let result: any;
  try {
    result = ctx.exlab.constructTradeBestRateForTargetDemand(
      ctx.native, tokenId, demandBase, ctx.input_pools, BigInt(Math.max(1, Math.floor(txFeePerByte))),
    );
  } catch {
    // InsufficientCapitalInPools / ValueError → no usable route.
    return null;
  }
  if (!result || typeof result !== 'object' || !result.summary) return null;

  const s = result.summary;
  const outBase = Number(s.demand ?? demandBase);
  const inSats = Number(s.supply ?? 0);
  if (!(inSats > 0) || !(outBase > 0)) return null;

  const entries = Array.isArray(result.entries) ? result.entries : [];
  const txFeeSats = typeof result.txfee === 'bigint' ? Number(result.txfee)
    : typeof s.txfee === 'bigint' ? Number(s.txfee) : 0;

  const outWhole = outBase / factor;
  return {
    tokenId,
    outTokenBase: outBase,
    outWhole,
    inputSats: inSats,
    satsPerToken: outWhole > 0 ? inSats / outWhole : 0,
    poolCount: entries.length,
    txFeeSats,
  };
}

/**
 * Phase 3 support: prepare a trade for `demandWhole` tokens and return the
 * RAW router result plus the live ExchangeLab + libauth handles, so the
 * execution module can call createTradeTx/verifyTradeTx on the SAME instance.
 * Still read-only (fetches pools, computes a route) — builds/signs nothing.
 */
export async function prepareTradeForDemand(
  tokenId: string,
  demandWhole: number,
  decimals: number,
  txFeePerByte = 1,
): Promise<{
  result: any; quote: CauldronRouteQuote; exlab: any; la: any; native: string;
} | null> {
  const id = tokenId.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id) || demandWhole <= 0) return null;
  const pools = await fetchPoolsForToken(id);
  if (!pools.length) return null;
  const ctx = await buildInputPools(id, pools);
  if (!ctx) return null;

  const factor = 10 ** Math.max(0, Math.floor(decimals));
  const demandBase = BigInt(Math.max(1, Math.floor(demandWhole * factor)));
  let result: any;
  try {
    result = ctx.exlab.constructTradeBestRateForTargetDemand(
      ctx.native, id, demandBase, ctx.input_pools, BigInt(Math.max(1, Math.floor(txFeePerByte))),
    );
  } catch {
    return null;
  }
  if (!result || typeof result !== 'object' || !result.summary) return null;

  const s = result.summary;
  const outBase = Number(s.demand ?? demandBase);
  const inSats = Number(s.supply ?? 0);
  if (!(inSats > 0) || !(outBase > 0)) return null;
  const entries = Array.isArray(result.entries) ? result.entries : [];
  const txFeeSats = typeof result.txfee === 'bigint' ? Number(result.txfee)
    : typeof s.txfee === 'bigint' ? Number(s.txfee) : 0;
  const outWhole = outBase / factor;

  const { la } = await loadExchangeLab();
  return {
    result,
    quote: {
      tokenId: id, outTokenBase: outBase, outWhole, inputSats: inSats,
      satsPerToken: outWhole > 0 ? inSats / outWhole : 0,
      poolCount: entries.length, txFeeSats,
    },
    exlab: ctx.exlab,
    la,
    native: ctx.native,
  };
}

/**
 * Sell path: prepare a trade that SUPPLIES `supplyWhole` tokens and demands
 * BCH, at the best rate across pools. Returns the raw router result + handles
 * (for execution) and a sell quote. Read-only. Mirror of prepareTradeForDemand
 * but with supply=token, demand=BCH via constructTradeBestRateForTargetSupply.
 */
export async function prepareSellForSupply(
  tokenId: string,
  supplyWhole: number,
  decimals: number,
  txFeePerByte = 1,
): Promise<{
  result: any; quote: CauldronSellQuote; exlab: any; la: any; native: string;
} | null> {
  const id = tokenId.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id) || supplyWhole <= 0) return null;
  const pools = await fetchPoolsForToken(id);
  if (!pools.length) return null;
  const ctx = await buildInputPools(id, pools);
  if (!ctx) return null;

  const factor = 10 ** Math.max(0, Math.floor(decimals));
  const supplyBase = BigInt(Math.max(1, Math.floor(supplyWhole * factor)));
  let result: any;
  try {
    // supply = token, demand = BCH, amount = tokens to sell.
    result = ctx.exlab.constructTradeBestRateForTargetSupply(
      id, ctx.native, supplyBase, ctx.input_pools, BigInt(Math.max(1, Math.floor(txFeePerByte))),
    );
  } catch {
    return null;
  }
  if (!result || typeof result !== 'object' || !result.summary) return null;

  const s = result.summary;
  const inBase = Number(s.supply ?? supplyBase);   // tokens sold
  const outSats = Number(s.demand ?? 0);           // BCH received
  if (!(inBase > 0) || !(outSats > 0)) return null;
  const entries = Array.isArray(result.entries) ? result.entries : [];
  const txFeeSats = typeof result.txfee === 'bigint' ? Number(result.txfee)
    : typeof s.txfee === 'bigint' ? Number(s.txfee) : 0;
  const inWhole = inBase / factor;

  const { la } = await loadExchangeLab();
  return {
    result,
    quote: {
      tokenId: id, inTokenBase: inBase, inWhole, outSats,
      satsPerToken: inWhole > 0 ? outSats / inWhole : 0,
      poolCount: entries.length, txFeeSats,
    },
    exlab: ctx.exlab,
    la,
    native: ctx.native,
  };
}

/**
 * Executable buy-quote: how much BCH it costs to buy `demandWhole` whole
 * tokens, routed across all live pools for the best rate. Read-only.
 * Fetches pools ONCE. Returns null when there's no usable liquidity.
 */
export async function quoteBuyTokens(
  tokenId: string,
  demandWhole: number,
  decimals: number,
  txFeePerByte = 1,
): Promise<CauldronRouteQuote | null> {
  const id = tokenId.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id) || demandWhole <= 0) return null;
  const pools = await fetchPoolsForToken(id);
  if (!pools.length) return null;
  const ctx = await buildInputPools(id, pools);
  if (!ctx) return null;
  return routeForDemand(ctx, id, demandWhole, decimals, txFeePerByte);
}

/**
 * Quote the token output for a USD spend. The router answers "cost for N
 * tokens", so we invert it to "tokens for $X" with a bounded binary search.
 *
 * Network cost: fetches pools ONCE; every search iteration is a pure,
 * in-memory route computation (no further requests) — Data-Saver friendly.
 */
export async function quoteBuyForUsd(
  tokenId: string,
  usd: number,
  bchPriceUsd: number,
  decimals: number,
  txFeePerByte = 1,
): Promise<CauldronRouteQuote | null> {
  const id = tokenId.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id) || usd <= 0 || bchPriceUsd <= 0) return null;
  const targetSats = Math.round((usd / bchPriceUsd) * SATS_PER_BCH);
  if (targetSats <= 0) return null;

  const pools = await fetchPoolsForToken(id); // ONE network call
  if (!pools.length) return null;
  const ctx = await buildInputPools(id, pools);
  if (!ctx) return null;

  const run = (demand: number) => routeForDemand(ctx, id, demand, decimals, txFeePerByte);

  let lo = 0, hi = 0, best: CauldronRouteQuote | null = null;
  // Grow a probe until its cost exceeds the budget (≤24 pure iterations).
  let probe = 1 / (10 ** Math.max(0, Math.floor(decimals))); // start at ~1 base unit
  probe = Math.max(probe, 1e-8);
  for (let i = 0; i < 24; i++) {
    const q = run(probe);
    if (!q) break;
    if (q.inputSats > targetSats) { hi = probe; break; }
    lo = probe; best = q;
    probe *= 2;
  }
  if (hi === 0) return best;

  for (let i = 0; i < 20 && hi - lo > Math.max(1e-9, lo * 0.001); i++) {
    const mid = (lo + hi) / 2;
    const q = run(mid);
    if (q && q.inputSats <= targetSats) { lo = mid; best = q; }
    else { hi = mid; }
  }
  return best;
}
