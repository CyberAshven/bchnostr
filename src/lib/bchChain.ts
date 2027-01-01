// ── On-chain BCH address stats ───────────────────────────────────
// A resilient helper for reading an address's on-chain activity.
//
// Crowdfund / goal progress bars need to count funds that were sent
// directly to a BCH address (QR scans, PayButton, CashDragon, etc.) —
// not just in-app Nostr pledges. A single explorer going down must
// never cause those donations to silently vanish, so we try several
// explorers in order and fall back gracefully.
//
// We expose BOTH figures because they answer different questions:
//   • `received` = funded_txo_sum  → "how much has this campaign ever
//     taken in?" This is the right number for a crowdfund total: it
//     does not drop when the creator sweeps the address to cold
//     storage or pays a vendor.
//   • `balance`  = funded − spent  → "what's sitting here right now?"
//
// Using `received` fixes the long-standing bug where an on-chain
// donation that was later spent (or the whole address swept) stopped
// counting toward the goal.

export interface AddressStats {
  /** Total sats ever received by the address (funded_txo_sum + mempool). */
  received: number;
  /** Current spendable balance (received − spent). */
  balance: number;
}

const PROXY = 'https://proxy.shakespeare.diy/?url=';

function nakedAddr(address: string): string {
  return address.replace(/^bitcoincash:/i, '').trim();
}

/** bchexplorer.cash — Blockstream/Esplora-style shape. */
async function fromBchExplorer(addr: string, signal: AbortSignal): Promise<AddressStats | null> {
  try {
    const target = encodeURIComponent(`https://bchexplorer.cash/api/v1/address/${addr}`);
    const res = await fetch(`${PROXY}${target}`, { signal });
    if (!res.ok) return null;
    const json = await res.json();
    const cs = json?.chain_stats;
    const ms = json?.mempool_stats;
    if (!cs && !ms) return null;
    const fundedConfirmed = cs?.funded_txo_sum ?? 0;
    const spentConfirmed = cs?.spent_txo_sum ?? 0;
    const fundedMempool = ms?.funded_txo_sum ?? 0;
    const spentMempool = ms?.spent_txo_sum ?? 0;
    const received = fundedConfirmed + fundedMempool;
    const balance = (fundedConfirmed - spentConfirmed) + (fundedMempool - spentMempool);
    if (received < 0) return null;
    return { received, balance: Math.max(0, balance) };
  } catch {
    return null;
  }
}

/** api.blockchair.com — dashboard shape. */
async function fromBlockchair(addr: string, signal: AbortSignal): Promise<AddressStats | null> {
  try {
    const target = encodeURIComponent(`https://api.blockchair.com/bitcoin-cash/dashboards/address/${addr}?limit=0`);
    const res = await fetch(`${PROXY}${target}`, { signal });
    if (!res.ok) return null;
    const json = await res.json();
    const addrData = json?.data?.[addr] || json?.data?.['bitcoincash:' + addr];
    const a = addrData?.address;
    if (!a) return null;
    const received = typeof a.received === 'number' ? a.received : null;
    const balance = typeof a.balance === 'number' ? a.balance : null;
    if (received === null && balance === null) return null;
    return {
      received: received ?? (balance ?? 0),
      balance: Math.max(0, balance ?? received ?? 0),
    };
  } catch {
    return null;
  }
}

/** fullstack.cash electrumx — balance only (no lifetime received), used as last resort. */
async function fromFullstack(addr: string, signal: AbortSignal): Promise<AddressStats | null> {
  try {
    const target = encodeURIComponent(`https://api.fullstack.cash/v5/electrumx/balance/bitcoincash:${addr}`);
    const res = await fetch(`${PROXY}${target}`, { signal });
    if (!res.ok) return null;
    const json = await res.json();
    const b = json?.balance;
    if (!b) return null;
    const confirmed = Number(b.confirmed) || 0;
    const unconfirmed = Number(b.unconfirmed) || 0;
    const balance = Math.max(0, confirmed + unconfirmed);
    // Electrum only gives current balance; treat it as the received floor.
    return { received: balance, balance };
  } catch {
    return null;
  }
}

/**
 * Fetch on-chain stats for a BCH address, trying multiple explorers.
 * Returns `null` only if every explorer failed — callers should keep
 * their previous value in that case rather than zeroing progress.
 */
export async function fetchAddressStats(
  address: string,
  opts: { timeoutMs?: number } = {},
): Promise<AddressStats | null> {
  const addr = nakedAddr(address);
  if (!addr) return null;
  const timeoutMs = opts.timeoutMs ?? 8000;

  const explorers = [fromBchExplorer, fromBlockchair, fromFullstack];
  for (const explorer of explorers) {
    // Each explorer gets its own timeout budget.
    const stats = await explorer(addr, AbortSignal.timeout(timeoutMs));
    if (stats) return stats;
  }
  return null;
}
