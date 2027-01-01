import { describe, it, expect } from 'vitest';
import {
  fiatRewardToSats,
  verifySatAmount,
  fiatAmountsEqual,
  SATS_PER_BCH,
} from './missionsMath';

describe('fiatRewardToSats', () => {
  it('computes a simple reward at a round price', () => {
    // $10 at $250/BCH = 0.04 BCH = 4,000,000 sats
    const { sats } = fiatRewardToSats('10.00', '250');
    expect(sats).toBe(4_000_000n);
  });

  it('matches whole-BCH conversion', () => {
    // reward equal to the price → exactly 1 BCH
    const { sats } = fiatRewardToSats('250.00', '250.00');
    expect(sats).toBe(BigInt(SATS_PER_BCH));
  });

  it('rounds half away from zero (half-up)', () => {
    // Construct a case whose exact sats is x.5 .
    // reward=1, price=8 → 1/8*1e8 = 12,500,000 (exact; no rounding) — adjust:
    // reward=3, price=8 → 3/8*1e8 = 37,500,000 (exact).
    // Use reward=1, price=3 → 33,333,333.33 → rounds down to 33,333,333
    const down = fiatRewardToSats('1', '3');
    expect(down.sats).toBe(33_333_333n);
    // reward=2, price=3 → 66,666,666.67 → rounds up to 66,666,667
    const up = fiatRewardToSats('2', '3');
    expect(up.sats).toBe(66_666_667n);
  });

  it('rounds a clean half up (away from zero)', () => {
    // Need value ending exactly in .5 sat. reward=1, price=8e8/… tricky;
    // use reward="0.000000005" BCH-equivalent via price trick:
    // sats = reward/price*1e8. Choose reward=1, price=200000000 →
    // 1/2e8*1e8 = 0.5 → half-up → 1
    const { sats } = fiatRewardToSats('1', '200000000');
    expect(sats).toBe(1n);
  });

  it('uses arbitrary precision (no float drift)', () => {
    // 0.1 + 0.2 style inputs that break IEEE-754. $0.30 at $0.1/BCH.
    const { sats } = fiatRewardToSats('0.30', '0.10');
    // 0.30/0.10 = 3 BCH exactly = 300,000,000 sats
    expect(sats).toBe(300_000_000n);
  });

  it('throws when a positive reward rounds to zero satoshis', () => {
    // reward tiny vs huge price → < 1 sat
    expect(() => fiatRewardToSats('0.00000001', '1000000000')).toThrow(/below one satoshi/i);
  });

  it('rejects a zero or negative reward', () => {
    expect(() => fiatRewardToSats('0', '250')).toThrow(/reward/i);
    expect(() => fiatRewardToSats('0.00', '250')).toThrow(/reward/i);
  });

  it('rejects a non-positive price', () => {
    expect(() => fiatRewardToSats('10', '0')).toThrow(/price/i);
  });

  it('rejects malformed decimal strings', () => {
    expect(() => fiatRewardToSats('abc', '250')).toThrow(/Invalid reward/i);
    expect(() => fiatRewardToSats('10', '2.5.0')).toThrow(/Invalid BCH price/i);
    expect(() => fiatRewardToSats('-5', '250')).toThrow(/Invalid reward/i);
  });

  it('returns normalized decimal strings for the record', () => {
    const r = fiatRewardToSats('10.000', '250.0');
    expect(r.rewardFiat).toBe('10');
    expect(r.bchFiat).toBe('250');
  });
});

describe('verifySatAmount', () => {
  it('confirms a correctly recorded amount', () => {
    expect(verifySatAmount('10.00', '250', 4_000_000n)).toBe(true);
    expect(verifySatAmount('10.00', '250', '4000000')).toBe(true);
  });

  it('rejects an incorrect amount', () => {
    expect(verifySatAmount('10.00', '250', 4_000_001n)).toBe(false);
    expect(verifySatAmount('10.00', '250', 3_999_999n)).toBe(false);
  });

  it('rejects when inputs are invalid', () => {
    expect(verifySatAmount('abc', '250', 1n)).toBe(false);
    expect(verifySatAmount('10', '0', 1n)).toBe(false);
    expect(verifySatAmount('10', '250', 'not-a-number')).toBe(false);
  });
});

describe('fiatAmountsEqual', () => {
  it('treats numerically equal strings as equal', () => {
    expect(fiatAmountsEqual('10', '10.00')).toBe(true);
    expect(fiatAmountsEqual('10.50', '10.5')).toBe(true);
  });
  it('treats different amounts as unequal', () => {
    expect(fiatAmountsEqual('10.00', '10.01')).toBe(false);
  });
  it('returns false on malformed input rather than throwing', () => {
    expect(fiatAmountsEqual('abc', '10')).toBe(false);
  });
});
