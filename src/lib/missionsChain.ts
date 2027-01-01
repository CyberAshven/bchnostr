// ── BCH Missions — independent on-chain payment verification ──────────
//
// Implements NIP.md § BCH Missions §11 and §15. Every payout (kind 8803) and
// every auto/hybrid customer payment (kind 8801) MUST be verified HERE by the
// consuming client — never trusted from a merchant assertion or a bare txid.
//
// What a verification proves (and does NOT prove):
//   ✓ a SPECIFIC output (txid:output_index) pays an EXPECTED address
//   ✓ that output's value is >= a required satoshi amount
//   ✓ the transaction has >= N confirmations (depth vs. the chain tip)
//   ✗ NOT who sent it, NOT referral attribution, NOT campaign eligibility
//     (those are merchant authorization — see §6A / §15.2)
//
// Design notes:
//   - Integer satoshis only (bigint). No float math.
//   - Blockchair is the INITIAL verified explorer (its tx dashboard shape and
//     /stats best_block_height were tested live during Phase 1). A second
//     explorer slot exists but is intentionally left unwired until its API is
//     tested and confirmed — adding an unverified source would risk accepting
//     malformed data as proof.
//   - All network calls go through the app's CORS proxy and respect the strict
//     CSP (connect-src https: is already allowed).
//   - Malformed responses and unreachable explorers yield an explicit
//     `unavailable` outcome, never a false `confirmed`.

const CORS_PROXY = 'https://proxy.shakespeare.diy/?url=';

/** MVP confirmation threshold (NIP.md §11). Configurable for future versions. */
export const DEFAULT_CONFIRMATIONS_REQUIRED = 1;

const TXID_RE = /^[0-9a-f]{64}$/;

/** Normalize a BCH address for comparison: drop the prefix, lowercase. */
export function normalizeBchAddress(addr: string): string {
  return (addr || '').replace(/^bitcoincash:/i, '').trim().toLowerCase();
}

/** A single output we need to verify. */
export interface OutputVerificationRequest {
  txid: string;
  outputIndex: number;
  /** Address the output must pay (merchant for §15.2, participant for §15.1). */
  expectedAddress: string;
  /** Minimum satoshis the output must carry. */
  minAmountSat: bigint;
  /** Confirmation depth required (default 1). */
  confirmationsRequired?: number;
}

export type VerificationStatus =
  /** Output matches address + amount + depth. Payment is proven. */
  | 'confirmed'
  /** Output matches address + amount but has too few confirmations yet. */
  | 'pending'
  /** Tx found but the output at that index does not pay the expected address. */
  | 'wrong-recipient'
  /** Output pays the right address but less than the required amount. */
  | 'insufficient-amount'
  /** No output exists at that index, or the tx has no such output. */
  | 'output-not-found'
  /** Transaction not found on-chain. */
  | 'tx-not-found'
  /** Explorer unreachable or returned malformed data — transient, retry. */
  | 'unavailable';

export interface VerificationResult {
  status: VerificationStatus;
  /** Satoshis actually paid to the expected address by the identified output. */
  paidSat?: bigint;
  /** Confirmations observed (undefined when unknown/unconfirmed). */
  confirmations?: number;
  /** Explorer that produced this result, for auditability. */
  source?: string;
}

/** Normalized view of a single transaction output. */
interface ChainOutput {
  index: number;
  address: string; // normalized
  valueSat: bigint;
}

/** Normalized view of a transaction from any explorer. */
interface ChainTx {
  outputs: ChainOutput[];
  /** Block height the tx was included in, or undefined while unconfirmed. */
  blockHeight?: number;
}

/** An explorer adapter: fetch a tx and the current chain tip height. */
interface ExplorerAdapter {
  name: string;
  fetchTx(txid: string, signal: AbortSignal): Promise<ChainTx | null>;
  fetchTipHeight(signal: AbortSignal): Promise<number | null>;
}

function proxied(url: string): string {
  return CORS_PROXY + encodeURIComponent(url);
}

function toSat(value: unknown): bigint | null {
  // Blockchair reports output value in satoshis as a number. Guard against
  // floats / NaN / negatives / non-finite and convert safely to bigint.
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return BigInt(value);
  }
  return null;
}

// ── Blockchair adapter (INITIAL verified explorer) ───────────────────
// Tx dashboard: https://api.blockchair.com/bitcoin-cash/dashboards/transaction/<txid>
//   → data[txid].outputs[] = { recipient, value, index? }   (value in sats)
//     data[txid].transaction.block_id  (block height, -1/0 while unconfirmed)
// Stats:        https://api.blockchair.com/bitcoin-cash/stats
//   → context.state  OR  data.best_block_height   (chain tip height)
const blockchair: ExplorerAdapter = {
  name: 'blockchair',

  async fetchTx(txid, signal) {
    try {
      const res = await fetch(
        proxied(`https://api.blockchair.com/bitcoin-cash/dashboards/transaction/${txid}`),
        { signal },
      );
      if (!res.ok) return null;
      const json = await res.json();
      const entry = json?.data?.[txid];
      if (!entry) {
        // data:[] or data:{} with no entry → the API answered but has no such tx.
        // Distinguish "answered, not found" from "unreachable" via the context.
        if (json?.context?.code === 200) return { outputs: [] }; // tx-not-found signal
        return null;
      }
      const rawOutputs = Array.isArray(entry.outputs) ? entry.outputs : [];
      const outputs: ChainOutput[] = [];
      for (let i = 0; i < rawOutputs.length; i++) {
        const o = rawOutputs[i];
        const valueSat = toSat(o?.value);
        if (valueSat === null) continue; // skip malformed output rows
        // Prefer the explicit index the API provides; fall back to array order.
        const index = typeof o?.index === 'number' ? o.index : i;
        outputs.push({
          index,
          address: normalizeBchAddress(String(o?.recipient ?? '')),
          valueSat,
        });
      }
      const blockId = entry?.transaction?.block_id;
      const blockHeight = typeof blockId === 'number' && blockId > 0 ? blockId : undefined;
      return { outputs, blockHeight };
    } catch {
      return null;
    }
  },

  async fetchTipHeight(signal) {
    try {
      const res = await fetch(proxied('https://api.blockchair.com/bitcoin-cash/stats'), { signal });
      if (!res.ok) return null;
      const json = await res.json();
      const h = json?.data?.best_block_height ?? json?.context?.state;
      return typeof h === 'number' && h > 0 ? h : null;
    } catch {
      return null;
    }
  },
};

/**
 * The ordered list of explorers used for verification. Blockchair only for now.
 * A second adapter MUST be added here only after its API shape is tested and
 * confirmed (see module header). Exported for tests to inject a stub.
 */
export const EXPLORERS: ExplorerAdapter[] = [blockchair];

/**
 * Verify a single on-chain output against address + amount + confirmation depth.
 *
 * Tries each configured explorer in order; the first that returns usable data
 * decides the result. If every explorer is unreachable/malformed, returns
 * `unavailable` (NEVER a false confirmation).
 *
 * @param req       what to verify
 * @param explorers injectable for testing (defaults to EXPLORERS)
 * @param timeoutMs per-explorer timeout
 */
export async function verifyOutput(
  req: OutputVerificationRequest,
  explorers: ExplorerAdapter[] = EXPLORERS,
  timeoutMs = 10000,
): Promise<VerificationResult> {
  const txid = (req.txid || '').trim().toLowerCase();
  if (!TXID_RE.test(txid)) return { status: 'tx-not-found' };
  if (!Number.isInteger(req.outputIndex) || req.outputIndex < 0) {
    return { status: 'output-not-found' };
  }
  const expected = normalizeBchAddress(req.expectedAddress);
  if (!expected) return { status: 'wrong-recipient' };
  const required = req.confirmationsRequired ?? DEFAULT_CONFIRMATIONS_REQUIRED;

  for (const explorer of explorers) {
    const tx = await explorer.fetchTx(txid, AbortSignal.timeout(timeoutMs));
    if (tx === null) continue; // this explorer failed — try the next

    // Explorer answered. If there are zero outputs, the tx wasn't found.
    if (tx.outputs.length === 0) return { status: 'tx-not-found', source: explorer.name };

    const output = tx.outputs.find(o => o.index === req.outputIndex);
    if (!output) return { status: 'output-not-found', source: explorer.name };

    if (output.address !== expected) {
      return { status: 'wrong-recipient', source: explorer.name, paidSat: BigInt(0) };
    }
    if (output.valueSat < req.minAmountSat) {
      return { status: 'insufficient-amount', source: explorer.name, paidSat: output.valueSat };
    }

    // Amount + recipient OK. Now confirmation depth.
    if (tx.blockHeight === undefined) {
      // Unconfirmed (in mempool) — correct output, just not deep enough yet.
      return { status: 'pending', source: explorer.name, paidSat: output.valueSat, confirmations: 0 };
    }

    const tip = await explorer.fetchTipHeight(AbortSignal.timeout(timeoutMs));
    if (tip === null) {
      // We proved the payment but can't measure depth right now. Report pending
      // rather than claim confirmed on unknown depth.
      return { status: 'pending', source: explorer.name, paidSat: output.valueSat };
    }
    const confirmations = tip - tx.blockHeight + 1;
    if (confirmations < required) {
      return { status: 'pending', source: explorer.name, paidSat: output.valueSat, confirmations };
    }
    return { status: 'confirmed', source: explorer.name, paidSat: output.valueSat, confirmations };
  }

  return { status: 'unavailable' };
}

// ── Duplicate-output protection across claims (NIP.md §15) ────────────
//
// Within a single campaign, the same (txid:output_index) MUST NOT substantiate
// more than one auto/hybrid conversion. This is a convergent heuristic over the
// events a client has actually seen — it strengthens as more events arrive and
// cannot be a global guarantee (see §15 "Limitations").

/** Canonical key for an output. */
export function outputKey(txid: string, outputIndex: number): string {
  return `${(txid || '').trim().toLowerCase()}:${outputIndex}`;
}

export interface DedupeEntry {
  /** Stable identifier of the claim/conversion citing this output. */
  id: string;
  txid: string;
  outputIndex: number;
  /** Used to pick the earliest citation (spec: earliest valid wins). */
  createdAt: number;
}

export interface DedupeResult {
  /** ids that are the first/earliest legitimate citation of their output. */
  accepted: Set<string>;
  /** ids rejected as duplicate citations of an already-claimed output. */
  duplicates: Set<string>;
}

/**
 * Resolve duplicate-output conflicts across a set of citations.
 *
 * Earliest `createdAt` wins; ties broken by lexicographically smaller `id`
 * (matching NIP.md §15). Deterministic so independent clients converge given
 * the same event set.
 */
export function resolveDuplicateOutputs(entries: DedupeEntry[]): DedupeResult {
  const ordered = [...entries].sort((a, b) =>
    a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const winnerByOutput = new Map<string, string>(); // outputKey → winning id
  const accepted = new Set<string>();
  const duplicates = new Set<string>();

  for (const e of ordered) {
    const key = outputKey(e.txid, e.outputIndex);
    const winner = winnerByOutput.get(key);
    if (winner === undefined) {
      winnerByOutput.set(key, e.id);
      accepted.add(e.id);
    } else {
      duplicates.add(e.id);
    }
  }
  return { accepted, duplicates };
}

/** Human-readable label for a verification status (for UI). */
export function describeVerification(status: VerificationStatus): string {
  switch (status) {
    case 'confirmed': return 'Confirmed on-chain';
    case 'pending': return 'Awaiting confirmations';
    case 'wrong-recipient': return 'Output does not pay the expected address';
    case 'insufficient-amount': return 'Output pays less than required';
    case 'output-not-found': return 'No such output in the transaction';
    case 'tx-not-found': return 'Transaction not found on-chain';
    case 'unavailable': return 'Could not reach a block explorer';
  }
}
