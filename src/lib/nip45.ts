// NIP-45 Event Counts helpers.
//
// Supports COUNT response validation, deterministic HyperLogLog offsets,
// merging HLL register vectors from multiple relays and basic estimation.

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { Filter } from 'nostr-tools';

export const HLL_REGISTERS = 256;

export interface CountResponse {
  count: number;
  approximate?: boolean;
  hll?: Uint8Array;
}

export interface CountMessage extends CountResponse {
  id: string;
}

export interface AggregatedCount {
  count: number;
  approximate: boolean;
  sources: number;
  hll?: Uint8Array;
}

/** Parse `["COUNT", id, {count, approximate?, hll?}]`. */
export function parseCountMessage(message: unknown): CountMessage | null {
  if (!Array.isArray(message) || message.length < 3 || message[0] !== 'COUNT') return null;
  if (typeof message[1] !== 'string' || message[1].length === 0) return null;
  const payload = message[2];
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const rec = payload as Record<string, unknown>;
  if (typeof rec.count !== 'number' || !Number.isInteger(rec.count) || rec.count < 0) return null;
  const result: CountMessage = { id: message[1], count: rec.count };
  if (rec.approximate === true) result.approximate = true;
  if (typeof rec.hll === 'string') {
    const hll = parseHll(rec.hll);
    if (hll) result.hll = hll;
  }
  return result;
}

/** Parse a 512-character hex HLL register vector. */
export function parseHll(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]{512}$/i.test(hex)) return null;
  return new Uint8Array(hex.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)));
}

/** Deterministic HLL offset from the first single-letter tag filter array. */
export function getHllOffset(filter: Filter): number | null {
  const record = filter as Record<string, unknown>;
  const key = Object.keys(record).find((k) => /^#[A-Za-z]$/.test(k));
  if (!key) return null;
  const values = record[key];
  if (!Array.isArray(values) || values.length === 0) return null;
  const first = values[0];
  if (typeof first !== 'string' || first.length === 0) return null;

  let hex: string;
  if (/^[0-9a-f]{64}$/i.test(first)) {
    hex = first.toLowerCase();
  } else {
    const address = first.match(/^\d+:[0-9a-f]{64}:.*$/i);
    if (address) {
      const parts = first.split(':');
      hex = parts[1].toLowerCase();
    } else {
      hex = bytesToHex(sha256(new TextEncoder().encode(first)));
    }
  }
  const nibble = parseInt(hex[32], 16);
  if (!Number.isFinite(nibble)) return null;
  return nibble + 8;
}

/** Merge HLL vectors by taking the highest register value. */
export function mergeHll(vectors: Uint8Array[]): Uint8Array {
  const merged = new Uint8Array(HLL_REGISTERS);
  for (const vector of vectors) {
    if (vector.length !== HLL_REGISTERS) continue;
    for (let i = 0; i < HLL_REGISTERS; i++) {
      if (vector[i] > merged[i]) merged[i] = vector[i];
    }
  }
  return merged;
}

/**
 * HyperLogLog estimate with the standard small-range correction.
 * Uses m = 256 registers and the 64-bit range correction constant.
 */
export function estimateHll(registers: Uint8Array): number {
  if (registers.length !== HLL_REGISTERS) return 0;
  const m = HLL_REGISTERS;
  const alpha = 0.7213 / (1 + 1.079 / m);
  let sum = 0;
  let zeros = 0;
  for (let i = 0; i < m; i++) {
    const value = registers[i];
    if (value === 0) zeros += 1;
    sum += Math.pow(2, -value);
  }
  let estimate = alpha * m * m / sum;
  if (estimate <= 2.5 * m && zeros > 0) {
    estimate = m * Math.log(m / zeros);
  }
  return Math.max(0, Math.round(estimate));
}

/**
 * Combine COUNT responses. HLL vectors are merged when any relay supplied one;
 * otherwise the largest exact count wins rather than summing duplicates.
 */
export function aggregateCountResponses(responses: CountResponse[]): AggregatedCount {
  if (responses.length === 0) return { count: 0, approximate: true, sources: 0 };
  const hlls = responses.map((r) => r.hll).filter((h): h is Uint8Array => !!h);
  if (hlls.length > 0) {
    const hll = mergeHll(hlls);
    return {
      count: estimateHll(hll),
      approximate: true,
      sources: responses.length,
      hll,
    };
  }
  return {
    count: Math.max(...responses.map((r) => r.count)),
    approximate: responses.some((r) => r.approximate),
    sources: responses.length,
  };
}

/** Merge a single event pubkey into an HLL vector (relay algorithm, offset supplied). */
export function addPubkeyToHll(registers: Uint8Array, pubkeyHex: string, offset: number): void {
  if (registers.length !== HLL_REGISTERS) throw new Error('Invalid HLL register count');
  if (!/^[0-9a-f]{64}$/i.test(pubkeyHex)) return;
  if (!Number.isInteger(offset) || offset < 8 || offset > 23) throw new Error('Invalid HLL offset');
  const bytes = pubkeyHex.match(/.{2}/g)!.map((b) => parseInt(b, 16));
  const registerIndex = bytes[offset];
  let leading = 0;
  let seenOne = false;
  for (let bit = offset * 8 + 8; bit < 256; bit++) {
    const byte = bytes[Math.floor(bit / 8)];
    const mask = 0x80 >> (bit % 8);
    if (byte & mask) {
      seenOne = true;
      break;
    }
    leading += 1;
  }
  const rank = (seenOne ? leading : leading) + 1;
  if (rank > registers[registerIndex]) registers[registerIndex] = rank;
}
