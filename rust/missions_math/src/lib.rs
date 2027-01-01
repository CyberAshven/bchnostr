//! Exact fiat-to-satoshi arithmetic for BCH Missions.
//!
//! Rewards are denominated in fiat and paid in integer satoshis using the
//! quoted BCH price:
//!
//! `sats = reward / price * 100_000_000`, rounded half-up to an integer.
//!
//! This crate uses arbitrary-precision integer arithmetic only, with no
//! floating point and no external dependencies. It compiles both as a native
//! library for tests and as a WebAssembly module for the browser client.

use std::cmp::Ordering;
use std::fmt::Write as _;

const BASE: u32 = 1_000_000_000;
const SATS_PER_BCH_EXP: i64 = 8;

/// Little-endian unsigned arbitrary-precision integer in base 1e9.
#[derive(Clone, Debug, PartialEq, Eq)]
struct BigUint {
    limbs: Vec<u32>,
}

impl BigUint {
    fn zero() -> Self {
        Self { limbs: Vec::new() }
    }

    fn is_zero(&self) -> bool {
        self.limbs.is_empty()
    }

    fn from_limbs(mut limbs: Vec<u32>) -> Self {
        while limbs.last() == Some(&0) {
            limbs.pop();
        }
        Self { limbs }
    }

    fn from_digits(digits: &str) -> Option<Self> {
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let trimmed = digits.trim_start_matches('0');
        if trimmed.is_empty() {
            return Some(Self::zero());
        }
        let bytes = trimmed.as_bytes();
        let mut limbs = Vec::with_capacity((bytes.len() + 8) / 9);
        let mut end = bytes.len();
        while end > 0 {
            let start = end.saturating_sub(9);
            let mut value: u32 = 0;
            for &b in &bytes[start..end] {
                value = value * 10 + u32::from(b - b'0');
            }
            limbs.push(value);
            end = start;
        }
        Some(Self::from_limbs(limbs))
    }

    fn to_decimal_string(&self) -> String {
        let Some(&top) = self.limbs.last() else {
            return "0".to_string();
        };
        let mut out = top.to_string();
        for &limb in self.limbs[..self.limbs.len() - 1].iter().rev() {
            let _ = write!(&mut out, "{limb:09}");
        }
        out
    }

    fn cmp(&self, other: &Self) -> Ordering {
        if self.limbs.len() != other.limbs.len() {
            return self.limbs.len().cmp(&other.limbs.len());
        }
        for (a, b) in self.limbs.iter().rev().zip(other.limbs.iter().rev()) {
            if a != b {
                return a.cmp(b);
            }
        }
        Ordering::Equal
    }

    fn add_small(&mut self, add: u32) {
        let mut carry = u64::from(add);
        let base = u64::from(BASE);
        let mut index = 0;
        while carry > 0 {
            if index == self.limbs.len() {
                self.limbs.push(0);
            }
            let sum = u64::from(self.limbs[index]) + carry;
            self.limbs[index] = (sum % base) as u32;
            carry = sum / base;
            index += 1;
        }
    }

    fn sub_assign(&mut self, other: &Self) {
        let mut borrow: i64 = 0;
        let base = i64::from(BASE);
        for index in 0..self.limbs.len() {
            let rhs = i64::from(other.limbs.get(index).copied().unwrap_or(0)) + borrow;
            let mut lhs = i64::from(self.limbs[index]) - rhs;
            if lhs < 0 {
                lhs += base;
                borrow = 1;
            } else {
                borrow = 0;
            }
            self.limbs[index] = lhs as u32;
        }
        debug_assert_eq!(borrow, 0, "sub_assign called with self < other");
        while self.limbs.last() == Some(&0) {
            self.limbs.pop();
        }
    }

    fn mul_small(&self, factor: u32) -> Self {
        if factor == 0 || self.is_zero() {
            return Self::zero();
        }
        let base = u64::from(BASE);
        let mut out = Vec::with_capacity(self.limbs.len() + 1);
        let mut carry: u64 = 0;
        for &limb in &self.limbs {
            let product = u64::from(limb) * u64::from(factor) + carry;
            out.push((product % base) as u32);
            carry = product / base;
        }
        while carry > 0 {
            out.push((carry % base) as u32);
            carry /= base;
        }
        Self::from_limbs(out)
    }

    fn mul_pow10(&self, exponent: usize) -> Self {
        if self.is_zero() {
            return Self::zero();
        }
        let chunks = exponent / 9;
        let remainder = exponent % 9;
        let mut scaled = if remainder == 0 {
            self.clone()
        } else {
            self.mul_small(10u32.pow(remainder as u32))
        };
        if chunks > 0 {
            let mut limbs = Vec::with_capacity(scaled.limbs.len() + chunks);
            limbs.extend(std::iter::repeat(0).take(chunks));
            limbs.extend_from_slice(&scaled.limbs);
            scaled = Self::from_limbs(limbs);
        }
        scaled
    }

    fn div_rem(&self, divisor: &Self) -> Option<(Self, Self)> {
        if divisor.is_zero() {
            return None;
        }
        if self.cmp(divisor) == Ordering::Less {
            return Some((Self::zero(), self.clone()));
        }

        // Common fast path: divisor fits in one limb.
        if divisor.limbs.len() == 1 {
            let d = u64::from(divisor.limbs[0]);
            let base = u64::from(BASE);
            let mut quotient = vec![0u32; self.limbs.len()];
            let mut remainder: u64 = 0;
            for index in (0..self.limbs.len()).rev() {
                let current = remainder * base + u64::from(self.limbs[index]);
                quotient[index] = (current / d) as u32;
                remainder = current % d;
            }
            return Some((
                Self::from_limbs(quotient),
                Self::from_limbs(vec![remainder as u32]),
            ));
        }

        // General long division in base 1e9. Each quotient limb is found with
        // binary search; inputs here are small (money amounts), so this stays
        // simple and allocation-light without a third-party bignum crate.
        let mut quotient = vec![0u32; self.limbs.len()];
        let mut remainder = Self::zero();
        for index in (0..self.limbs.len()).rev() {
            let digit = self.limbs[index];
            if !remainder.is_zero() {
                remainder.limbs.insert(0, digit);
            } else if digit != 0 {
                remainder.limbs.push(digit);
            }
            if remainder.cmp(divisor) == Ordering::Less {
                continue;
            }
            let mut low: u64 = 1;
            let mut high: u64 = u64::from(BASE - 1);
            let mut best: u32 = 0;
            while low <= high {
                let mid = low + (high - low) / 2;
                let product = divisor.mul_small(mid as u32);
                match product.cmp(&remainder) {
                    Ordering::Equal => {
                        best = mid as u32;
                        break;
                    }
                    Ordering::Less => {
                        best = mid as u32;
                        low = mid + 1;
                    }
                    Ordering::Greater => {
                        if mid == 0 {
                            break;
                        }
                        high = mid - 1;
                    }
                }
            }
            quotient[index] = best;
            if best > 0 {
                let product = divisor.mul_small(best);
                remainder.sub_assign(&product);
            }
        }
        Some((Self::from_limbs(quotient), remainder))
    }
}

#[derive(Clone, Debug)]
struct Decimal {
    coeff: BigUint,
    scale: usize,
    normalized: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct SatConversion {
    sats: String,
    reward_fiat: String,
    bch_fiat: String,
}

fn parse_decimal(raw: &str, label: &str) -> Result<Decimal, String> {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    let mut dot: Option<usize> = None;
    let mut valid = !bytes.is_empty();

    if valid {
        for (index, &b) in bytes.iter().enumerate() {
            if b == b'.' {
                if dot.is_some() {
                    valid = false;
                    break;
                }
                dot = Some(index);
            } else if !b.is_ascii_digit() {
                valid = false;
                break;
            }
        }
    }
    if let Some(position) = dot {
        if position == 0 || position + 1 == bytes.len() {
            valid = false;
        }
    }
    if !valid {
        return Err(format!(
            "Invalid {label}: expected a non-negative decimal string, got \"{raw}\""
        ));
    }

    let scale = match dot {
        Some(position) => bytes.len() - position - 1,
        None => 0,
    };
    let mut digits = String::with_capacity(bytes.len());
    for &b in bytes {
        if b != b'.' {
            digits.push(b as char);
        }
    }
    let coeff = BigUint::from_digits(&digits)
        .ok_or_else(|| format!("Invalid {label}: could not parse decimal"))?;
    let normalized = normalize_decimal(trimmed, dot);
    Ok(Decimal {
        coeff,
        scale,
        normalized,
    })
}

fn normalize_decimal(trimmed: &str, dot: Option<usize>) -> String {
    let (integer_part, fractional_part) = match dot {
        Some(position) => (&trimmed[..position], &trimmed[position + 1..]),
        None => (trimmed, ""),
    };
    let integer_trimmed = integer_part.trim_start_matches('0');
    let integer_out = if integer_trimmed.is_empty() {
        "0"
    } else {
        integer_trimmed
    };
    let fractional_out = fractional_part.trim_end_matches('0');
    if fractional_out.is_empty() {
        integer_out.to_string()
    } else {
        format!("{integer_out}.{fractional_out}")
    }
}

fn fiat_reward_to_sats_inner(
    reward_fiat: &str,
    bch_fiat: &str,
) -> Result<SatConversion, String> {
    let reward = parse_decimal(reward_fiat, "reward amount")?;
    let price = parse_decimal(bch_fiat, "BCH price")?;

    if price.coeff.is_zero() {
        return Err("Invalid BCH price: must be greater than zero".to_string());
    }
    if reward.coeff.is_zero() {
        return Err("Invalid reward: must be greater than zero".to_string());
    }

    let exponent = SATS_PER_BCH_EXP + price.scale as i64 - reward.scale as i64;
    let (numerator, denominator) = if exponent >= 0 {
        (
            reward.coeff.mul_pow10(exponent as usize),
            price.coeff.clone(),
        )
    } else {
        (
            reward.coeff.clone(),
            price.coeff.mul_pow10((-exponent) as usize),
        )
    };

    let (mut quotient, remainder) = numerator
        .div_rem(&denominator)
        .ok_or_else(|| "Invalid BCH price: division by zero".to_string())?;
    let twice_remainder = remainder.mul_small(2);
    if twice_remainder.cmp(&denominator) != Ordering::Less {
        quotient.add_small(1);
    }
    if quotient.is_zero() {
        return Err(
            "Reward is below one satoshi at the quoted price; cannot pay zero.".to_string(),
        );
    }

    Ok(SatConversion {
        sats: quotient.to_decimal_string(),
        reward_fiat: reward.normalized,
        bch_fiat: price.normalized,
    })
}

fn parse_recorded_sats(raw: &str) -> Option<BigUint> {
    let trimmed = raw.trim();
    let body = trimmed.strip_prefix('+').unwrap_or(trimmed);
    BigUint::from_digits(body)
}

fn verify_sat_amount_inner(reward_fiat: &str, bch_fiat: &str, recorded_sats: &str) -> bool {
    let Ok(expected) = fiat_reward_to_sats_inner(reward_fiat, bch_fiat) else {
        return false;
    };
    let Some(recorded) = parse_recorded_sats(recorded_sats) else {
        return false;
    };
    recorded.to_decimal_string() == expected.sats
}

fn fiat_amounts_equal_inner(a: &str, b: &str) -> bool {
    let Ok(left) = parse_decimal(a, "amount") else {
        return false;
    };
    let Ok(right) = parse_decimal(b, "amount") else {
        return false;
    };
    left.normalized == right.normalized
}

fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(&mut out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out
}

fn error_json(message: &str) -> String {
    format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(message))
}

fn success_json(conversion: &SatConversion) -> String {
    format!(
        "{{\"ok\":true,\"sats\":\"{}\",\"rewardFiat\":\"{}\",\"bchFiat\":\"{}\"}}",
        conversion.sats, conversion.reward_fiat, conversion.bch_fiat
    )
}

unsafe fn input_str<'a>(ptr: *const u8, len: usize) -> Result<&'a str, ()> {
    if len == 0 {
        return Ok("");
    }
    if ptr.is_null() {
        return Err(());
    }
    let bytes = std::slice::from_raw_parts(ptr, len);
    std::str::from_utf8(bytes).map_err(|_| ())
}

fn return_string(value: String) -> u64 {
    let bytes = value.into_bytes().into_boxed_slice();
    let len = bytes.len();
    let ptr = Box::into_raw(bytes) as *mut u8 as u32;
    ((len as u64) << 32) | u64::from(ptr)
}

#[no_mangle]
pub extern "C" fn wasm_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let Ok(layout) = std::alloc::Layout::from_size_align(len, 1) else {
        return std::ptr::null_mut();
    };
    unsafe { std::alloc::alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = std::alloc::Layout::from_size_align(len, 1) {
        unsafe { std::alloc::dealloc(ptr, layout) };
    }
}

#[no_mangle]
pub extern "C" fn wasm_free_result(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        let slice = std::ptr::slice_from_raw_parts_mut(ptr, len);
        let _ = Box::from_raw(slice);
    }
}

#[no_mangle]
pub extern "C" fn wasm_fiat_reward_to_sats_json(
    reward_ptr: *const u8,
    reward_len: usize,
    price_ptr: *const u8,
    price_len: usize,
) -> u64 {
    let result = (|| {
        let reward =
            unsafe { input_str(reward_ptr, reward_len) }.map_err(|_| "Invalid input: UTF-8")?;
        let price =
            unsafe { input_str(price_ptr, price_len) }.map_err(|_| "Invalid input: UTF-8")?;
        match fiat_reward_to_sats_inner(reward, price) {
            Ok(conversion) => Ok(success_json(&conversion)),
            Err(error) => Ok(error_json(&error)),
        }
    })();
    match result {
        Ok(json) => return_string(json),
        Err(error) => return_string(error_json(error)),
    }
}

#[no_mangle]
pub extern "C" fn wasm_verify_sat_amount(
    reward_ptr: *const u8,
    reward_len: usize,
    price_ptr: *const u8,
    price_len: usize,
    recorded_ptr: *const u8,
    recorded_len: usize,
) -> u32 {
    let Ok(reward) = (unsafe { input_str(reward_ptr, reward_len) }) else {
        return 0;
    };
    let Ok(price) = (unsafe { input_str(price_ptr, price_len) }) else {
        return 0;
    };
    let Ok(recorded) = (unsafe { input_str(recorded_ptr, recorded_len) }) else {
        return 0;
    };
    u32::from(verify_sat_amount_inner(reward, price, recorded))
}

#[no_mangle]
pub extern "C" fn wasm_fiat_amounts_equal(
    a_ptr: *const u8,
    a_len: usize,
    b_ptr: *const u8,
    b_len: usize,
) -> u32 {
    let Ok(a) = (unsafe { input_str(a_ptr, a_len) }) else {
        return 0;
    };
    let Ok(b) = (unsafe { input_str(b_ptr, b_len) }) else {
        return 0;
    };
    u32::from(fiat_amounts_equal_inner(a, b))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conversion(reward: &str, price: &str) -> SatConversion {
        fiat_reward_to_sats_inner(reward, price).expect("valid conversion")
    }

    #[test]
    fn big_uint_decimal_roundtrip() {
        for text in [
            "0",
            "1",
            "999999999",
            "1000000000",
            "123456789012345678901234567890",
            "0000100",
        ] {
            let parsed = BigUint::from_digits(text).expect("digits");
            let expected = text.trim_start_matches('0');
            assert_eq!(
                parsed.to_decimal_string(),
                if expected.is_empty() { "0" } else { expected }
            );
        }
    }

    #[test]
    fn big_uint_mul_pow10_and_add() {
        let value = BigUint::from_digits("12345").unwrap();
        assert_eq!(
            value.mul_pow10(18).to_decimal_string(),
            "12345000000000000000000"
        );
        let mut value = BigUint::from_digits("999999999").unwrap();
        value.add_small(1);
        assert_eq!(value.to_decimal_string(), "1000000000");
    }

    #[test]
    fn big_uint_division_multi_limb() {
        let numerator = BigUint::from_digits("1000000000000000000000000000000").unwrap();
        let divisor = BigUint::from_digits("12345678901234567890").unwrap();
        let (q, r) = numerator.div_rem(&divisor).unwrap();
        assert_eq!(q.to_decimal_string(), "81000000729");
        assert_eq!(r.to_decimal_string(), "81910000008190");
        assert!(r.cmp(&divisor) == Ordering::Less);
    }

    #[test]
    fn computes_simple_reward_at_round_price() {
        let result = conversion("10.00", "250");
        assert_eq!(result.sats, "4000000");
        assert_eq!(result.reward_fiat, "10");
        assert_eq!(result.bch_fiat, "250");
    }

    #[test]
    fn matches_whole_bch_conversion() {
        let result = conversion("250.00", "250.00");
        assert_eq!(result.sats, "100000000");
    }

    #[test]
    fn rounds_third_cases() {
        assert_eq!(conversion("1", "3").sats, "33333333");
        assert_eq!(conversion("2", "3").sats, "66666667");
    }

    #[test]
    fn rounds_exact_half_up() {
        assert_eq!(conversion("1", "200000000").sats, "1");
        // 3/2 = 1.5 sats -> rounds to 2.
        assert_eq!(conversion("3", "200000000").sats, "2");
        // 1/2 = 0.5 sats -> rounds to 1.
        assert_eq!(conversion("1", "200000000").sats, "1");
    }

    #[test]
    fn uses_arbitrary_precision_without_float_drift() {
        assert_eq!(conversion("0.30", "0.10").sats, "300000000");
        assert_eq!(conversion("0.1", "0.3").sats, "33333333");
        let huge = conversion(
            "123456789012345678901234567890.123456789",
            "98765432109876543210.987654321",
        );
        assert!(!huge.sats.is_empty());
    }

    #[test]
    fn rejects_below_one_satoshi() {
        let error = fiat_reward_to_sats_inner("0.00000001", "1000000000").unwrap_err();
        assert!(error.to_lowercase().contains("below one satoshi"));
    }

    #[test]
    fn rejects_zero_or_negative_or_malformed() {
        assert!(fiat_reward_to_sats_inner("0", "250")
            .unwrap_err()
            .contains("reward"));
        assert!(fiat_reward_to_sats_inner("0.00", "250")
            .unwrap_err()
            .contains("reward"));
        assert!(fiat_reward_to_sats_inner("10", "0")
            .unwrap_err()
            .contains("price"));
        assert!(fiat_reward_to_sats_inner("abc", "250")
            .unwrap_err()
            .contains("Invalid reward"));
        assert!(fiat_reward_to_sats_inner("10", "2.5.0")
            .unwrap_err()
            .contains("Invalid BCH price"));
        assert!(fiat_reward_to_sats_inner("-5", "250")
            .unwrap_err()
            .contains("Invalid reward"));
        assert!(fiat_reward_to_sats_inner("1.", "250").is_err());
        assert!(fiat_reward_to_sats_inner(".5", "250").is_err());
        assert!(fiat_reward_to_sats_inner("1e3", "250").is_err());
    }

    #[test]
    fn normalizes_decimal_strings() {
        let result = conversion("10.000", "250.0");
        assert_eq!(result.reward_fiat, "10");
        assert_eq!(result.bch_fiat, "250");
        assert_eq!(
            parse_decimal(" 00010.500 ", "amount").unwrap().normalized,
            "10.5"
        );
    }

    #[test]
    fn verifies_recorded_amounts() {
        assert!(verify_sat_amount_inner("10.00", "250", "4000000"));
        assert!(verify_sat_amount_inner("10.00", "250", "0004000000"));
        assert!(verify_sat_amount_inner("10.00", "250", "+4000000"));
        assert!(!verify_sat_amount_inner("10.00", "250", "4000001"));
        assert!(!verify_sat_amount_inner("10.00", "250", "3999999"));
        assert!(!verify_sat_amount_inner("abc", "250", "1"));
        assert!(!verify_sat_amount_inner("10", "0", "1"));
        assert!(!verify_sat_amount_inner("10", "250", "not-a-number"));
        assert!(!verify_sat_amount_inner("10", "250", "-4000000"));
    }

    #[test]
    fn compares_fiat_amounts() {
        assert!(fiat_amounts_equal_inner("10", "10.00"));
        assert!(fiat_amounts_equal_inner("10.50", "10.5"));
        assert!(fiat_amounts_equal_inner("0", "0.000"));
        assert!(!fiat_amounts_equal_inner("10.00", "10.01"));
        assert!(!fiat_amounts_equal_inner("abc", "10"));
        assert!(!fiat_amounts_equal_inner("10", ""));
    }

    #[test]
    fn property_small_integer_rewards_match_integer_rounding() {
        let mut seed: u64 = 0x9e3779b97f4a7c15;
        for _ in 0..1000 {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let reward = (seed >> 33) % 1_000_000 + 1;
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let price = (seed >> 33) % 10_000_000 + 1;
            let numerator = u128::from(reward) * 100_000_000;
            let denominator = u128::from(price);
            let quotient = numerator / denominator;
            let rem = numerator % denominator;
            let expected = if rem * 2 >= denominator {
                quotient + 1
            } else {
                quotient
            };
            if expected == 0 {
                assert!(fiat_reward_to_sats_inner(
                    &reward.to_string(),
                    &price.to_string()
                )
                .is_err());
            } else {
                let got = conversion(&reward.to_string(), &price.to_string());
                assert_eq!(got.sats, expected.to_string());
            }
        }
    }

    #[test]
    fn json_escapes_error_text() {
        let json = error_json("bad \"input\"\\\n");
        assert_eq!(json, "{\"ok\":false,\"error\":\"bad \\\"input\\\"\\\\\\n\"}");
        let success = success_json(&SatConversion {
            sats: "4000000".into(),
            reward_fiat: "10".into(),
            bch_fiat: "250".into(),
        });
        assert_eq!(
            success,
            "{\"ok\":true,\"sats\":\"4000000\",\"rewardFiat\":\"10\",\"bchFiat\":\"250\"}"
        );
    }
}
