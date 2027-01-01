// ── Automated NIP-05 verification (scheduled) ─────────────────────
//
// Runs on a schedule (every 2 minutes). For each paid claim it:
//
//   1. Reads kind 30078 claim receipts (t=bch-nip05) from the relays.
//   2. Confirms the recorded txid on the Bitcoin Cash chain (0-conf):
//        • the tx pays PLATFORM_FEE_ADDRESS
//        • the amount is worth >= ~$1 at the tx's time (live BCH price)
//        • the txid hasn't already been used to grant another name
//        • the name isn't already held by a different pubkey
//   3. Publishes a signed kind 30078 GRANT
//        (d = bchnostr/nip05-override/<name>, p = claimant)
//      from the dedicated GRANT key. The directory honours grants from
//      that key, so the badge then appears for everyone — no operator
//      action, no redeploy.
//
// ── Trust ──
// The claimant's own receipt proves nothing (anyone can publish one).
// The ONLY thing that authorises a badge is this function confirming the
// payment on-chain and THEN signing a grant with the operator-controlled
// GRANT key. The grant key's nsec lives only in the GRANT_NSEC env var.
//
// ── Why a crash here is safe (unlike the directory function) ──
// This function never serves users. If it throws, the schedule simply
// retries in 2 minutes. So heavier crypto/relay work is acceptable here,
// whereas the request-serving directory must stay dependency-free.

import { finalizeEvent, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { nip19 } from 'nostr-tools';

const PLATFORM_FEE_ADDRESS = 'bitcoincash:qzfczm3kc9j8aw0pjm5azym8s8xg07ssru5yr5qepj';
const OPERATOR_PUBKEY = 'df5bcaba9e74cc1764c9773ae160299dde5acf79416e2c96758dba225e6707cc';

const CLAIM_KIND = 30078;
const CLAIM_D_PREFIX = 'bchnostr/nip05/';
const GRANT_D_PREFIX = 'bchnostr/nip05-override/';
const CLAIM_TAG = 'bch-nip05';

// $1, with tolerance for price wiggle / rounding at claim time.
const FEE_USD_TARGET = 1;
const FEE_USD_MIN = 0.95;

const RELAYS = [
  'wss://relay.bchnostr.com',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.net',
  'wss://purplepag.es',
];

const RELAY_TIMEOUT_MS = 8000;
const PUBLISH_TIMEOUT_MS = 6000;
const HEX64 = /^[0-9a-f]{64}$/;
const NAME_RE = /^[a-z0-9_.-]+$/;
const SATS_PER_BCH = 1e8;

// ── Relay helpers ────────────────────────────────────────────────

/** Collect events matching a filter from one relay. Never rejects. */
function queryRelay(url, filter) {
  return new Promise(resolve => {
    let ws;
    const events = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* already closed */ }
      resolve(events);
    };
    const timer = setTimeout(finish, RELAY_TIMEOUT_MS);
    try { ws = new WebSocket(url); } catch { finish(); return; }
    const subId = 'vc_' + Math.random().toString(36).slice(2, 10);
    ws.onopen = () => {
      try { ws.send(JSON.stringify(['REQ', subId, filter])); }
      catch { finish(); }
    };
    ws.onmessage = msg => {
      try {
        const data = JSON.parse(typeof msg.data === 'string' ? msg.data : String(msg.data));
        if (data[0] === 'EVENT' && data[1] === subId && data[2]) events.push(data[2]);
        else if (data[0] === 'EOSE' && data[1] === subId) finish();
      } catch { /* ignore malformed frame */ }
    };
    ws.onerror = finish;
    ws.onclose = finish;
  });
}

/** Query every relay and de-dupe events by id. */
async function queryAll(filter) {
  if (typeof WebSocket === 'undefined') return [];
  const results = await Promise.all(RELAYS.map(u => queryRelay(u, filter)));
  const byId = new Map();
  for (const list of results) for (const ev of list) if (ev?.id) byId.set(ev.id, ev);
  return [...byId.values()];
}

/** Publish a signed event to all relays. Resolves once sent (best effort). */
function publishToRelay(url, event) {
  return new Promise(resolve => {
    let ws;
    let settled = false;
    const finish = () => { if (settled) return; settled = true; clearTimeout(timer); try { ws?.close(); } catch { /* noop */ } resolve(); };
    const timer = setTimeout(finish, PUBLISH_TIMEOUT_MS);
    try { ws = new WebSocket(url); } catch { finish(); return; }
    ws.onopen = () => { try { ws.send(JSON.stringify(['EVENT', event])); } catch { /* noop */ } };
    ws.onmessage = msg => {
      try {
        const data = JSON.parse(typeof msg.data === 'string' ? msg.data : String(msg.data));
        if (data[0] === 'OK' && data[1] === event.id) finish();
      } catch { /* ignore */ }
    };
    ws.onerror = finish;
    ws.onclose = finish;
  });
}

async function publishAll(event) {
  await Promise.all(RELAYS.map(u => publishToRelay(u, event)));
}

// ── On-chain verification (Bitcoin Cash, 0-conf) ─────────────────
//
// Mirrors src/lib/paymentAudit.ts exactly — same two BCH explorers, same
// CashAddr normalisation. mempool.space is a BTC explorer and rejects
// CashAddr, so it is NOT used here. These explorers return unconfirmed
// (mempool / 0-conf) transactions as well as confirmed ones.

/** Normalise a CashAddr for comparison (strip bitcoincash: prefix, lowercase). */
function normAddr(a) {
  return String(a || '').replace(/^bitcoincash:/i, '').toLowerCase();
}

/**
 * Total sats a given BCH tx pays to the fee address. Returns 0 when the
 * tx pays us nothing; returns null when neither explorer could be reached
 * (so the caller can tell "didn't pay" from "couldn't check").
 */
async function satsPaidToFeeAddress(txid) {
  const want = normAddr(PLATFORM_FEE_ADDRESS);

  // 1) bchexplorer.cash — Blockstream-style shape.
  try {
    const res = await fetch(`https://bchexplorer.cash/api/v1/tx/${txid}`, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const json = await res.json();
      const outs = Array.isArray(json?.vout) ? json.vout : null;
      if (outs) {
        let sats = 0;
        for (const o of outs) {
          const addr = normAddr(o?.scriptpubkey_address || o?.address || '');
          if (addr && addr === want) sats += Number(o?.value ?? 0);
        }
        return sats;
      }
    }
  } catch { /* fall through to the next explorer */ }

  // 2) blockchair bitcoin-cash — different shape, same question.
  try {
    const res = await fetch(
      `https://api.blockchair.com/bitcoin-cash/dashboards/transaction/${txid}`,
      { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } },
    );
    if (res.ok) {
      const json = await res.json();
      const data = json?.data?.[txid];
      const outs = Array.isArray(data?.outputs) ? data.outputs : null;
      if (outs) {
        let sats = 0;
        for (const o of outs) {
          const addr = normAddr(o?.recipient || '');
          if (addr && addr === want) sats += Number(o?.value ?? 0);
        }
        return sats;
      }
    }
  } catch { /* both explorers failed */ }

  return null; // couldn't verify this run — retry next cycle
}

/** Live BCH/USD price, with a couple of fallbacks. Returns 0 on failure. */
async function fetchBchUsd() {
  const sources = [
    ['https://api.coingecko.com/api/v3/simple/price?ids=bitcoin-cash&vs_currencies=usd',
      j => j?.['bitcoin-cash']?.usd],
    ['https://api.coinbase.com/v2/prices/BCH-USD/spot',
      j => Number(j?.data?.amount)],
  ];
  for (const [url, pick] of sources) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      const price = Number(pick(await res.json()));
      if (Number.isFinite(price) && price > 0) return price;
    } catch { /* try next */ }
  }
  return 0;
}

// ── Claim / grant parsing ────────────────────────────────────────

function tagVal(ev, name) {
  return ev.tags?.find(t => t[0] === name)?.[1];
}

/** Pull { name, txid } from a claim event. null if unusable. */
function parseClaim(ev) {
  const d = tagVal(ev, 'd') || '';
  if (!d.startsWith(CLAIM_D_PREFIX)) return null;
  const name = d.slice(CLAIM_D_PREFIX.length).trim().toLowerCase();
  if (!name || !NAME_RE.test(name)) return null;

  // txid: prefer the `fee` tag, fall back to JSON body.
  let txid = ev.tags?.find(t => t[0] === 'fee')?.[1];
  if (!txid) { try { txid = JSON.parse(ev.content)?.txid; } catch { /* none */ } }
  if (typeof txid !== 'string' || !HEX64.test(txid.trim().toLowerCase())) return null;

  return {
    name,
    txid: txid.trim().toLowerCase(),
    pubkey: ev.pubkey,
    created_at: ev.created_at || 0,
  };
}

// ── Main ─────────────────────────────────────────────────────────

export default async function handler() {
  const log = (...a) => console.log('[verify-claims]', ...a);

  // Resolve the grant signing key from the env.
  const rawNsec = process.env.GRANT_NSEC || '';
  if (!rawNsec) { log('GRANT_NSEC not set — nothing to do'); return new Response('no key', { status: 200 }); }

  let sk;
  try {
    const decoded = nip19.decode(rawNsec.trim());
    if (decoded.type !== 'nsec') throw new Error('not an nsec');
    sk = decoded.data; // Uint8Array
  } catch (e) {
    log('GRANT_NSEC invalid:', e?.message || e);
    return new Response('bad key', { status: 200 });
  }
  const grantPubkey = getPublicKey(sk);

  // 1. Existing grants — our replay memory. name -> pubkey already granted.
  const grantEvents = await queryAll({
    kinds: [CLAIM_KIND],
    authors: [OPERATOR_PUBKEY, grantPubkey],
    limit: 5000,
  });
  const grantedName = new Map();   // name -> pubkey
  const usedTxids = new Set();     // txids already spent on a grant
  for (const ev of grantEvents) {
    const d = tagVal(ev, 'd') || '';
    if (!d.startsWith(GRANT_D_PREFIX)) continue;
    const name = d.slice(GRANT_D_PREFIX.length).trim().toLowerCase();
    const p = tagVal(ev, 'p');
    if (name && p) {
      const prev = grantedName.get(name);
      // keep newest per name
      if (!prev || (ev.created_at || 0) > (prev.created_at || 0)) {
        grantedName.set(name, { pubkey: p.trim().toLowerCase(), created_at: ev.created_at || 0 });
      }
    }
    const usedTx = tagVal(ev, 'fee');
    if (usedTx) usedTxids.add(usedTx.trim().toLowerCase());
  }

  // 2. All paid claims.
  const claimEvents = await queryAll({
    kinds: [CLAIM_KIND],
    '#t': [CLAIM_TAG],
    limit: 5000,
  });

  // Earliest claim per name wins (whoever paid for it first owns it).
  const claimByName = new Map();
  for (const ev of claimEvents) {
    const c = parseClaim(ev);
    if (!c) continue;
    const prev = claimByName.get(c.name);
    if (!prev || c.created_at < prev.created_at) claimByName.set(c.name, c);
  }

  log(`claims=${claimByName.size} existing-grants=${grantedName.size} used-txids=${usedTxids.size}`);

  // 3. Price once for the whole run.
  const bchUsd = await fetchBchUsd();
  if (!bchUsd) { log('no BCH price — skipping this run'); return new Response('no price', { status: 200 }); }

  let granted = 0;
  const results = [];

  for (const [name, claim] of claimByName) {
    // Already granted to this exact pubkey? Nothing to do.
    const existing = grantedName.get(name);
    if (existing && existing.pubkey === claim.pubkey.toLowerCase()) continue;
    // Name already granted to someone ELSE — first holder keeps it.
    if (existing && existing.pubkey !== claim.pubkey.toLowerCase()) {
      results.push(`skip ${name}: held by another pubkey`);
      continue;
    }
    // This txid already bought a badge — no replay.
    if (usedTxids.has(claim.txid)) {
      results.push(`skip ${name}: txid already used`);
      continue;
    }

    // Verify payment on-chain (0-conf).
    const sats = await satsPaidToFeeAddress(claim.txid);
    if (sats === null) {
      // Neither explorer answered — don't judge the claim on a lookup
      // failure. Leave it for the next run.
      results.push(`retry ${name}: explorers unreachable`);
      continue;
    }
    if (sats <= 0) { results.push(`skip ${name}: tx pays fee address 0`); continue; }
    const usd = (sats / SATS_PER_BCH) * bchUsd;
    if (usd < FEE_USD_MIN) {
      results.push(`skip ${name}: paid $${usd.toFixed(2)} < $${FEE_USD_MIN}`);
      continue;
    }

    // Passed every check — sign and publish the grant.
    try {
      const now = Math.floor(Date.now() / 1000);
      const unsigned = {
        kind: CLAIM_KIND,
        created_at: now,
        tags: [
          ['d', GRANT_D_PREFIX + name],
          ['p', claim.pubkey.toLowerCase()],
          ['fee', claim.txid],           // records which tx paid for this grant
          ['alt', `NIP-05 verification grant: ${name}@bchnostr.com`],
        ],
        content: JSON.stringify({
          name,
          pubkey: claim.pubkey.toLowerCase(),
          txid: claim.txid,
          amountSats: sats,
          usd: Number(usd.toFixed(2)),
          grantedAt: now,
          auto: true,
        }),
      };
      const signed = finalizeEvent(unsigned, sk);
      if (!verifyEvent(signed)) throw new Error('self-verify failed');
      await publishAll(signed);
      usedTxids.add(claim.txid);
      grantedName.set(name, { pubkey: claim.pubkey.toLowerCase(), created_at: now });
      granted++;
      results.push(`GRANTED ${name} -> ${claim.pubkey.slice(0, 12)} ($${usd.toFixed(2)})`);
    } catch (e) {
      results.push(`error ${name}: ${e?.message || e}`);
    }
  }

  log(`done — granted ${granted} this run`);
  for (const r of results) log('  ' + r);

  return new Response(JSON.stringify({ granted, results }, null, 2), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

// Netlify scheduled function: run every 2 minutes.
export const config = {
  schedule: '*/2 * * * *',
};
