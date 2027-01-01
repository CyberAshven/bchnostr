// ── Cauldron swap execution (Phase 3) ────────────────────────────
//
// Composes the Phase-1 router + Phase-2 wallet into a real, in-app,
// non-custodial BCH→token swap:
//
//   route (prepareTradeForDemand)              [Phase 1, read-only]
//     → user's SpendableCoins (fetchSpendableCoins)  [Phase 2, read-only]
//     → createTradeTx(trade, coins, payout→user)      [build, local]
//     → MIN-OUTPUT / slippage guard                   [safety]
//     → verifyTradeTx(tx)                              [protocol validity]
//     → broadcastRawTx(txbin)                          [the only on-chain write]
//
// HARD SAFETY RULES (every one enforced here):
//   • Local signing only. The WIF is passed in-memory by the caller; it is
//     never stored or transmitted. libauth signs in-browser.
//   • NEVER broadcast without (a) a fresh route, (b) output ≥ minOutputBase
//     (the user's slippage floor), AND (c) verifyTradeTx() passing. Any
//     failure throws BEFORE broadcast — no partial/forced trades.
//   • No mocked success: the returned txid is the real broadcast result.
//   • Non-custodial: no server ever sees the key, coins, or tx.
//
// This module does NOTHING on its own; a caller (the confirm UI) invokes
// executeBuy() in response to an explicit user confirmation.

import { prepareTradeForDemand, prepareSellForSupply, type CauldronRouteQuote } from './cauldronRoute';
import { deriveSigner, fetchSpendableCoins, broadcastRawTx, cashaddrToLockingBytecode } from './cauldronWallet';
import { PLATFORM_FEE_ADDRESS, PLATFORM_FEE_PERCENT, BCH_DUST_LIMIT } from './platform';

/** BCHNostr service fee for a swap, in sats: 1% of the BCH input, ADDED on top
 *  (the user pays input + fee; the token output is unchanged). Returns 0 when
 *  it would fall below the dust limit — a sub-dust output is impossible, so no
 *  fee is charged on tiny swaps rather than silently inflating miner fee. */
export function swapFeeSats(inputSats: number): number {
  const fee = Math.ceil(Math.max(0, inputSats) * PLATFORM_FEE_PERCENT);
  return fee >= BCH_DUST_LIMIT ? fee : 0;
}

export interface SwapExecuteParams {
  tokenId: string;
  /** Whole tokens the user wants to buy (the route target). */
  demandWhole: number;
  decimals: number;
  /** The user's wallet WIF — in memory only; never persisted/sent. */
  wif: string;
  /** Slippage tolerance as a fraction (0.01 = 1%). Sets the min-output floor. */
  slippage: number;
  /** Network fee rate, sats/byte. */
  txFeePerByte?: number;
}

export interface SwapExecuteResult {
  txid: string;
  /** Token base units actually output by the built+verified tx. */
  outTokenBase: number;
  /** BCH spent (sats), from the route (excludes the BCHNostr fee). */
  inputSats: number;
  /** BCHNostr service fee paid as a separate output, in sats (0 if sub-dust). */
  feeSats: number;
  quote: CauldronRouteQuote;
}

/** Thrown when the built trade would yield less than the slippage floor. */
export class SlippageExceededError extends Error {
  constructor(public expected: number, public got: number) {
    super(`Output ${got} below minimum ${expected} (slippage guard)`);
    this.name = 'SlippageExceededError';
  }
}

/**
 * Execute a BCH→token buy. Returns the broadcast txid on success; throws on
 * any failure (no funds move unless everything passes).
 */
export async function executeBuy(params: SwapExecuteParams): Promise<SwapExecuteResult> {
  const { tokenId, demandWhole, decimals, wif, slippage } = params;
  const txFeePerByte = params.txFeePerByte ?? 1;
  if (!wif) throw new Error('Wallet is locked or unavailable');
  if (demandWhole <= 0) throw new Error('Enter an amount to buy');
  if (!(slippage >= 0 && slippage < 0.5)) throw new Error('Invalid slippage');

  // 1) Fresh route for the target demand (read-only).
  const prep = await prepareTradeForDemand(tokenId, demandWhole, decimals, txFeePerByte);
  if (!prep) throw new Error('No route / insufficient liquidity for this trade');
  const { result, quote, exlab, la, native } = prep;

  // 2) Derive the signer + fetch the user's spendable coins (read-only chain).
  const signer = await deriveSigner(wif);
  const coins = await fetchSpendableCoins(signer, wif);
  if (!coins.length) throw new Error('No spendable BCH in your wallet');

  // 3) Payout rules:
  //    • BCHNostr service fee — a FIXED BCH output to the platform address,
  //      1% of the BCH input, ADDED on top (token output unchanged). Only
  //      included when it clears the dust limit; otherwise no fee is charged.
  //      It's an explicit on-chain output (transparent + auditable), and the
  //      confirm UI shows the amount — never a hidden skim.
  //    • CHANGE — collects the bought tokens + remaining BCH change back to
  //      the user's own address.
  const feeSats = swapFeeSats(quote.inputSats);
  const payout_rules: any[] = [];
  if (feeSats > 0) {
    payout_rules.push({
      type: 'FIXED',
      amount: BigInt(feeSats),
      locking_bytecode: await cashaddrToLockingBytecode(PLATFORM_FEE_ADDRESS),
    });
  }
  payout_rules.push({
    type: 'CHANGE',
    locking_bytecode: signer.lockingBytecode,
    add_change_to_txfee_when_bch_change_is_dust: true,
  });

  // The trade list the router produced (first arg to createTradeTx).
  const poolTradeList = result.entries ?? result.pool_trade_list ?? result.trade ?? result;

  // 4) Build + sign the transaction locally (libauth inside CashLab).
  let txResult: any;
  try {
    txResult = exlab.createTradeTx(poolTradeList, coins, payout_rules, null, BigInt(Math.max(1, Math.floor(txFeePerByte))));
  } catch (e) {
    throw new Error(`Could not build the swap transaction: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!txResult || !txResult.txbin) throw new Error('Swap transaction build produced no output');

  // 5) MIN-OUTPUT / slippage guard — compute the token amount the built tx
  //    actually pays the user and require it to clear the floor BEFORE verify
  //    or broadcast. Protects against pool state moving since the quote.
  const factor = 10 ** Math.max(0, Math.floor(decimals));
  const minOutputBase = Math.floor(quote.outTokenBase * (1 - slippage));
  const actualOutBase = tokenOutputToUser(txResult, signer.lockingBytecode, tokenId, la);
  if (actualOutBase < minOutputBase) {
    throw new SlippageExceededError(minOutputBase, actualOutBase);
  }

  // 6) Verify the transaction is protocol-valid (satisfies every pool's AMM
  //    constraint, conserves value, scripts run). Throws if not.
  try {
    exlab.verifyTradeTx(txResult);
  } catch (e) {
    throw new Error(`Transaction failed verification, not broadcasting: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 7) Only now — verified + within slippage — broadcast the real tx.
  const txid = await broadcastRawTx(txResult.txbin, wif);
  void factor;

  return {
    txid,
    outTokenBase: actualOutBase,
    inputSats: quote.inputSats,
    feeSats,
    quote,
  };
}

export interface SellExecuteParams {
  tokenId: string;
  /** Whole tokens the user wants to sell. */
  supplyWhole: number;
  decimals: number;
  /** The user's wallet WIF — in memory only; never persisted/sent. */
  wif: string;
  /** Slippage tolerance as a fraction (0.01 = 1%). Sets the min-BCH-out floor. */
  slippage: number;
  txFeePerByte?: number;
}

export interface SellExecuteResult {
  txid: string;
  /** BCH proceeds (sats) the tx pays the user, after the BCHNostr fee. */
  outSats: number;
  /** Tokens sold, base units. */
  inTokenBase: number;
  /** BCHNostr service fee (sats) taken from the proceeds (0 if sub-dust). */
  feeSats: number;
}

/**
 * Execute a token→BCH sell. Supplies the user's token UTXOs, receives BCH.
 * Mirror of executeBuy with the same hard safety rules: local signing only,
 * min-BCH-out slippage guard, verifyTradeTx before broadcast, real txid.
 */
export async function executeSell(params: SellExecuteParams): Promise<SellExecuteResult> {
  const { tokenId, supplyWhole, decimals, wif, slippage } = params;
  const txFeePerByte = params.txFeePerByte ?? 1;
  if (!wif) throw new Error('Wallet is locked or unavailable');
  if (supplyWhole <= 0) throw new Error('Enter an amount to sell');
  if (!(slippage >= 0 && slippage < 0.5)) throw new Error('Invalid slippage');

  // 1) Fresh sell route (supply token, demand BCH).
  const prep = await prepareSellForSupply(tokenId, supplyWhole, decimals, txFeePerByte);
  if (!prep) throw new Error('No route / insufficient liquidity to sell this amount');
  const { result, quote, exlab, la } = prep;

  // 2) Signer + coins (includes the user's token UTXOs for this category).
  const signer = await deriveSigner(wif);
  const coins = await fetchSpendableCoins(signer, wif);
  if (!coins.length) throw new Error('No spendable UTXOs in your wallet');

  // 3) BCHNostr fee — 1% of the BCH proceeds, as an explicit FIXED output
  //    (deducted from what the user nets). Only when it clears dust.
  const feeSats = swapFeeSats(quote.outSats);
  const payout_rules: any[] = [];
  if (feeSats > 0) {
    payout_rules.push({
      type: 'FIXED',
      amount: BigInt(feeSats),
      locking_bytecode: await cashaddrToLockingBytecode(PLATFORM_FEE_ADDRESS),
    });
  }
  // CHANGE returns the BCH proceeds (+ any token change) to the user.
  payout_rules.push({
    type: 'CHANGE',
    locking_bytecode: signer.lockingBytecode,
    add_change_to_txfee_when_bch_change_is_dust: true,
  });

  const poolTradeList = result.entries ?? result.pool_trade_list ?? result.trade ?? result;

  // 4) Build + sign locally.
  let txResult: any;
  try {
    txResult = exlab.createTradeTx(poolTradeList, coins, payout_rules, null, BigInt(Math.max(1, Math.floor(txFeePerByte))));
  } catch (e) {
    throw new Error(`Could not build the sell transaction: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!txResult || !txResult.txbin) throw new Error('Sell transaction build produced no output');

  // 5) MIN-BCH-OUT / slippage guard: the net BCH to the user must clear the
  //    quoted proceeds minus the fee and the slippage tolerance.
  const minOutSats = Math.floor((quote.outSats - feeSats) * (1 - slippage));
  const actualBchToUser = bchOutputToUser(txResult, signer.lockingBytecode);
  if (actualBchToUser < minOutSats) {
    throw new SlippageExceededError(minOutSats, actualBchToUser);
  }

  // 6) Verify before broadcast.
  try {
    exlab.verifyTradeTx(txResult);
  } catch (e) {
    throw new Error(`Transaction failed verification, not broadcasting: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 7) Broadcast.
  const txid = await broadcastRawTx(txResult.txbin, wif);
  void la;

  return { txid, outSats: actualBchToUser, inTokenBase: quote.inTokenBase, feeSats };
}

/**
 * Sum the pure-BCH (no token) output value sent to the user's own locking
 * bytecode. Used by the sell slippage guard.
 */
function bchOutputToUser(txResult: any, userLocking: Uint8Array): number {
  const eq = (a: Uint8Array, b: Uint8Array) =>
    a && b && a.length === b.length && a.every((v, i) => v === b[i]);
  const payouts = Array.isArray(txResult.payouts_info) ? txResult.payouts_info : [];
  let total = 0;
  let sawOutput = false;
  for (const p of payouts) {
    const out = p?.output;
    if (!out) continue;
    sawOutput = true;
    if (out.locking_bytecode && !eq(out.locking_bytecode, userLocking)) continue;
    if (out.token) continue; // count only pure-BCH outputs as proceeds
    total += Number(out.amount ?? 0);
  }
  if (sawOutput) return total;
  const outputs = txResult.libauth_generated_transaction?.outputs ?? [];
  for (const out of outputs) {
    if (out.lockingBytecode && !eq(out.lockingBytecode, userLocking)) continue;
    if (out.token) continue;
    total += Number(out.valueSatoshis ?? out.amount ?? 0);
  }
  return total;
}

/**
 * Sum the token (of `tokenId`) sent to the user's own locking bytecode in the
 * built transaction's outputs. Used by the slippage guard. Reads the libauth
 * generated transaction's outputs; falls back to the router's payouts_info.
 */
function tokenOutputToUser(txResult: any, userLocking: Uint8Array, tokenId: string, la: any): number {
  const id = tokenId.toLowerCase();
  const eq = (a: Uint8Array, b: Uint8Array) =>
    a && b && a.length === b.length && a.every((v, i) => v === b[i]);

  // Preferred: payouts_info carries the resolved outputs + rules.
  const payouts = Array.isArray(txResult.payouts_info) ? txResult.payouts_info : [];
  let total = 0;
  let sawOutput = false;
  for (const p of payouts) {
    const out = p?.output;
    if (!out) continue;
    sawOutput = true;
    const locking: Uint8Array | undefined = out.locking_bytecode;
    if (locking && !eq(locking, userLocking)) continue;
    const tok = out.token;
    if (tok && String(tok.token_id).toLowerCase() === id) {
      total += Number(tok.amount ?? 0);
    }
  }
  if (sawOutput) return total;

  // Fallback: scan the libauth transaction outputs directly.
  const tx = txResult.libauth_generated_transaction;
  const outputs = tx?.outputs ?? [];
  for (const out of outputs) {
    const locking: Uint8Array | undefined = out.lockingBytecode;
    if (locking && !eq(locking, userLocking)) continue;
    const tok = out.token;
    if (tok && la.binToHex(tok.category).toLowerCase() === id) {
      total += Number(tok.amount ?? 0);
    }
  }
  return total;
}
