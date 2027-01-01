// ── BCH Missions — fiat↔satoshi reward math (NIP.md § BCH Missions §12) ──
//
// Rewards are denominated in FIAT. The satoshi amount is computed at payout
// time from the fiat reward and the quoted BCH price, and recorded on the
// payout event. Every independent client MUST compute the SAME integer so a
// payout is reproducibly verifiable.
//
// Rules (normative, from the approved spec §12):
//   sats = reward_fiat / bch_fiat × 100_000_000
//   - arbitrary-precision DECIMAL arithmetic (NEVER IEEE-754 floats)
//   - round HALF-UP / away from zero to the nearest integer satoshi
//   - a positive reward that rounds to 0 sats is an ERROR (reward below 1 sat)
//   - fiat is a decimal string; satoshis are an integer (returned as bigint)
//
// decimal.js is configured locally per-operation via Decimal.set in a cloned
// constructor so we never mutate global precision used elsewhere.

import Decimal from 'decimal.js';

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
 * A Decimal constructor configured for monetary work:
 *   - ample precision (40 significant digits)
 *   - ROUND_HALF_UP = round half away from zero (Decimal.ROUND_HALF_UP)
 * Using a cloned constructor avoids touching global Decimal config that other
 * code may rely on.
 */
const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

/** Validate a fiat decimal string: non-negative, finite, decimal notation. */
function parseFiat(value: string, label: string): Decimal {
  const trimmed = (value ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid ${label}: expected a non-negative decimal string, got "${value}"`);
  }
  const d = new Money(trimmed);
  if (!d.isFinite()) throw new Error(`Invalid ${label}: not finite`);
  return d;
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
  const reward = parseFiat(rewardFiat, 'reward amount');
  const price = parseFiat(bchFiat, 'BCH price');

  if (price.lte(0)) {
    throw new Error('Invalid BCH price: must be greater than zero');
  }
  if (reward.lte(0)) {
    throw new Error('Invalid reward: must be greater than zero');
  }

  // sats = reward / price * 1e8, rounded half-up to an integer.
  const satsDecimal = reward.div(price).times(SATS_PER_BCH);
  const rounded = satsDecimal.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

  if (rounded.lte(0)) {
    // A positive reward worth less than one satoshi must not silently pay zero.
    throw new Error('Reward is below one satoshi at the quoted price; cannot pay zero.');
  }

  return {
    sats: BigInt(rounded.toFixed(0)),
    rewardFiat: reward.toString(),
    bchFiat: price.toString(),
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
  let expected: bigint;
  try {
    expected = fiatRewardToSats(rewardFiat, bchFiat).sats;
  } catch {
    return false;
  }
  let recorded: bigint;
  try {
    recorded = typeof recordedSats === 'bigint' ? recordedSats : BigInt((recordedSats ?? '').toString().trim());
  } catch {
    return false;
  }
  return expected === recorded;
}

/**
 * Compare two fiat amounts for exact numeric equality (spec §9 claim-quote
 * matching: equal currency is checked separately; this checks the amount).
 */
export function fiatAmountsEqual(a: string, b: string): boolean {
  try {
    return parseFiat(a, 'amount').equals(parseFiat(b, 'amount'));
  } catch {
    return false;
  }
}
