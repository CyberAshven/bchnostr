// ── BCH Missions — fiat↔satoshi reward math (NIP.md § BCH Missions §12) ──
//
// Rewards are denominated in FIAT. The satoshi amount is computed at payout
// time from the fiat reward and the quoted BCH price, and recorded on the
// payout event. Every independent client MUST compute the SAME integer so a
// payout is reproducibly verifiable.
//
// Rules (normative, from the approved spec §12):
//   sats = reward_fiat / bch_fiat × 100_000_000
//   - arbitrary-precision integer arithmetic (NEVER IEEE-754 floats)
//   - round HALF-UP / away from zero to the nearest integer satoshi
//   - a positive reward that rounds to 0 sats is an ERROR (reward below 1 sat)
//   - fiat is a decimal string; satoshis are an integer (returned as bigint)
//
// The arithmetic lives in Rust (rust/missions_math), compiled to WebAssembly
// and bundled in src/lib/rust/missionsMathWasm.ts. This module is the stable
// JavaScript API used by the client and tests.

import {
  fiatRewardToSatsRust,
  verifySatAmountRust,
  fiatAmountsEqualRust,
} from './rust/missionsMathRust';

/** Satoshis per whole BCH. */
export const SATS_PER_BCH = 100_000_000;

export interface SatConversion {
  /** The computed payout amount in integer satoshis. */
  sats: bigint;
  /** The fiat reward used, normalized as a decimal string. */
  rewardFiat: string;
  /** The BCH price used (fiat per 1 BCH), as a decimal string. */
  bchFiat: string;
}

/**
 * Convert a fiat reward to integer satoshis at the quoted BCH price.
 *
 * @param rewardFiat  reward amount in fiat, decimal string (e.g. "10.00")
 * @param bchFiat     price of 1 BCH in the SAME fiat currency, decimal string
 *                    (e.g. "250.12345678")
 * @throws if inputs are malformed, the price is non-positive, or a positive
 *         reward rounds to zero satoshis.
 */
export function fiatRewardToSats(rewardFiat: string, bchFiat: string): SatConversion {
  const result = fiatRewardToSatsRust(rewardFiat, bchFiat);
  return {
    sats: result.sats,
    rewardFiat: result.rewardFiat,
    bchFiat: result.bchFiat,
  };
}

/**
 * Recompute and verify that a recorded `amount_sat` matches what the fiat
 * reward and quoted price imply. Independent verifiers use this to confirm a
 * payout event's satoshi amount is correct (spec §12: "a discrepancy is a
 * validation failure").
 *
 * Returns true only on an exact integer match.
 */
export function verifySatAmount(
  rewardFiat: string,
  bchFiat: string,
  recordedSats: bigint | string,
): boolean {
  const recorded = typeof recordedSats === 'bigint'
    ? recordedSats.toString()
    : String(recordedSats ?? '').trim();
  return verifySatAmountRust(rewardFiat, bchFiat, recorded);
}

/**
 * Compare two fiat amounts for exact numeric equality (spec §9 claim-quote
 * matching: equal currency is checked separately; this checks the amount).
 */
export function fiatAmountsEqual(a: string, b: string): boolean {
  return fiatAmountsEqualRust(a, b);
}
