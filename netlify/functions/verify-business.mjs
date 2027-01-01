// ── Automated business verification (scheduled) ───────────────────
//
// Sibling of verify-claims.mjs (the NIP-05 backend), for the PAID business
// verification layer (kind 30078, see src/lib/businessVerify.ts). Runs on a
// schedule (every 2 minutes). For each business-verify claim it:
//
//   1. Reads kind 30078 claim receipts (t=bch-business-verify-claim) from the
//      relays. The claim is authored BY the business (its 30499 pubkey) and
//      carries the payment txid.
//   2. Confirms the recorded txid on the Bitcoin Cash chain (0-conf):
//        • the tx pays PLATFORM_FEE_ADDRESS
//        • the amount is worth >= the admin-configured yearly fee (in USD, at
//          the tx's time / live BCH price), minus a small tolerance
//        • the txid hasn't already been used to grant this business a badge
//   3. Publishes a signed kind 30078 GRANT
//        (d = bchnostr/business-verify-grant/<business-pubkey>, p = business,
//         content = { businessPubkey, issuedBy, startAt, expiresAt, txid, … })
//      from the dedicated GRANT key. Every client honours grants from that key
//      (VERIFY_GRANT_ISSUERS), so the Verified BCH Business badge then appears
//      for everyone — no operator action, no redeploy.
//
// ── Trust ──
// The business's own receipt proves nothing (anyone can publish one). The ONLY
// thing that authorises a badge is this function confirming the payment
// on-chain and THEN signing a grant with the operator-controlled GRANT key.
// The grant key's nsec lives only in the GRANT_NSEC env var (shared with the
// NIP-05 backend — same key, same trust boundary).
//
// ── Revocations are respected ──
// If the operator has manually REVOKED a business (a grant with revoked:true),
// this function will NOT auto-re-grant it unless the business has PAID AGAIN
// with a claim published after that revocation. This mirrors the on-device
// PENDING logic in computeVerificationState.
//
// ── Why a crash here is safe ──
// This function never serves users. If it throws, the schedule simply retries
// in 2 minutes.

import { finalizeEvent, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { nip19 } from 'nostr-tools';

const PLATFORM_FEE_ADDRESS = 'bitcoincash:qzfczm3kc9j8aw0pjm5azym8s8xg07ssru5yr5qepj';
const OPERATOR_PUBKEY = 'df5bcaba9e74cc1764c9773ae160299dde5acf79416e2c96758dba225e6707cc';

const KIND = 30078;

// Claim: published by the business (one per business).
const CLAIM_D = 'bchnostr/business-verify';
const CLAIM_TAG = 'bch-business-verify-claim';

// Grant: published by a trusted issuer (the trust boundary).
const GRANT_D_PREFIX = 'bchnostr/business-verify-grant/';
const GRANT_TAG = 'bch-business-verify';

// Fee config: published by the operator (admin-settable).
const CONFIG_D = 'bchnostr/business-verify-config';

// Default yearly fee in USD (mirrors DEFAULT_BUSINESS_VERIFY_FEE_USD).
const DEFAULT_FEE_USD = 10;
// Accept >= 80% of the expected fee — BCH price moves between quote and
// broadcast and the wallet shaves a little for miner fees (mirrors
// AMOUNT_TOLERANCE in src/lib/paymentAudit.ts).
const AMOUNT_TOLERANCE = 0.8;

// Verification lasts one year.
const PERIOD_SECS = 365 * 86400;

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
    const subId = 'vb_' + Math.random().toString(36).slice(2, 10);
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
// CashAddr, so it is NOT used here.

function normAddr(a) {
  return String(a || '').replace(/^bitcoincash:/i, '').toLowerCase();
}

/**
 * Total sats a given BCH tx pays to the fee address. Returns 0 when the tx
 * pays us nothing; returns null when neither explorer could be reached (so
 * the caller can tell "didn't pay" from "couldn't check").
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

// ── Parsing ──────────────────────────────────────────────────────

function tagVal(ev, name) {
  return ev.tags?.find(t => t[0] === name)?.[1];
}

/** Pull { pubkey, txid } from a business claim event. null if unusable. */
function parseClaim(ev) {
  if ((tagVal(ev, 'd') || '') !== CLAIM_D) return null;
  if (!ev.tags?.some(t => t[0] === 't' && t[1] === CLAIM_TAG)) return null;

  // txid: prefer the `fee` tag, fall back to JSON body.
  let txid = ev.tags?.find(t => t[0] === 'fee')?.[1];
  if (!txid) { try { txid = JSON.parse(ev.content)?.txid; } catch { /* none */ } }
  if (typeof txid !== 'string' || !HEX64.test(txid.trim().toLowerCase())) return null;

  const pubkey = String(ev.pubkey || '').trim().toLowerCase();
  if (!HEX64.test(pubkey)) return null;

  return { pubkey, txid: txid.trim().toLowerCase(), created_at: ev.created_at || 0 };
}

/** The current admin-configured fee in USD (operator-signed). */
function parseFeeConfig(events) {
  let best = DEFAULT_FEE_USD;
  let bestAt = 0;
  for (const ev of events) {
    if (String(ev.pubkey || '').toLowerCase() !== OPERATOR_PUBKEY) continue;
    if ((tagVal(ev, 'd') || '') !== CONFIG_D) continue;
    if ((ev.created_at || 0) <= bestAt) continue;
    try {
      const fee = Number(JSON.parse(ev.content)?.feeUsd);
      if (Number.isFinite(fee) && fee > 0) { best = fee; bestAt = ev.created_at || 0; }
    } catch { /* ignore malformed config */ }
  }
  return best;
}

// ── Main ─────────────────────────────────────────────────────────

export default async function handler() {
  const log = (...a) => console.log('[verify-business]', ...a);

  // Resolve the grant signing key from the env (shared with verify-claims).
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

  // 1. Existing grants (from operator or grant key) + fee config — one query.
  const issuerEvents = await queryAll({
    kinds: [KIND],
    authors: [OPERATOR_PUBKEY, grantPubkey],
    limit: 5000,
  });

  const feeUsd = parseFeeConfig(issuerEvents);

  // Newest grant per business + set of txids already spent on a grant.
  const grantByBiz = new Map(); // pubkey -> { revoked, txid, expiresAt, created_at }
  const usedTxids = new Set();
  for (const ev of issuerEvents) {
    const d = tagVal(ev, 'd') || '';
    if (!d.startsWith(GRANT_D_PREFIX)) continue;
    let body = {};
    try { body = JSON.parse(ev.content) || {}; } catch { body = { revoked: true }; }
    const biz = String(body.businessPubkey || tagVal(ev, 'p') || '').trim().toLowerCase();
    if (!HEX64.test(biz)) continue;
    // d-tag must match the business it claims to verify.
    if (d.slice(GRANT_D_PREFIX.length) !== biz) continue;

    const prev = grantByBiz.get(biz);
    if (!prev || (ev.created_at || 0) > prev.created_at) {
      grantByBiz.set(biz, {
        revoked: body.revoked === true,
        txid: typeof body.txid === 'string' ? body.txid.toLowerCase() : '',
        expiresAt: Number(body.expiresAt) || 0,
        created_at: ev.created_at || 0,
      });
    }
    const usedTx = tagVal(ev, 'fee') || (typeof body.txid === 'string' ? body.txid : '');
    if (usedTx && HEX64.test(usedTx.toLowerCase())) usedTxids.add(usedTx.toLowerCase());
  }

  // 2. All business-verify claims. Newest claim per business wins (a business
  //    re-paying to renew publishes a fresh claim with a new txid).
  const claimEvents = await queryAll({
    kinds: [KIND],
    '#t': [CLAIM_TAG],
    limit: 5000,
  });
  const claimByBiz = new Map();
  for (const ev of claimEvents) {
    const c = parseClaim(ev);
    if (!c) continue;
    const prev = claimByBiz.get(c.pubkey);
    if (!prev || c.created_at > prev.created_at) claimByBiz.set(c.pubkey, c);
  }

  log(`fee=$${feeUsd} claims=${claimByBiz.size} grants=${grantByBiz.size} used-txids=${usedTxids.size}`);

  // 3. Price once for the whole run.
  const bchUsd = await fetchBchUsd();
  if (!bchUsd) { log('no BCH price — skipping this run'); return new Response('no price', { status: 200 }); }

  const now = Math.floor(Date.now() / 1000);
  const minUsd = feeUsd * AMOUNT_TOLERANCE;

  let granted = 0;
  const results = [];

  for (const [biz, claim] of claimByBiz) {
    const existing = grantByBiz.get(biz);

    // This exact txid already bought this business a grant — no replay,
    // no double-grant, nothing to renew.
    if (usedTxids.has(claim.txid)) continue;

    // Operator revoked AFTER this claim was published → honour the human
    // decision; don't auto-re-grant until the business pays again.
    if (existing && existing.revoked && existing.created_at >= claim.created_at) {
      results.push(`skip ${biz.slice(0, 10)}: operator-revoked after claim`);
      continue;
    }

    // Already actively verified against an OLDER/other txid, and this claim's
    // txid was already used → nothing to do. (Handled by usedTxids above.)
    // A NEW txid here means a renewal or a first grant — proceed to verify.

    // Verify payment on-chain (0-conf).
    const sats = await satsPaidToFeeAddress(claim.txid);
    if (sats === null) {
      results.push(`retry ${biz.slice(0, 10)}: explorers unreachable`);
      continue;
    }
    if (sats <= 0) { results.push(`skip ${biz.slice(0, 10)}: tx pays fee address 0`); continue; }
    const usd = (sats / SATS_PER_BCH) * bchUsd;
    if (usd < minUsd) {
      results.push(`skip ${biz.slice(0, 10)}: paid $${usd.toFixed(2)} < $${minUsd.toFixed(2)}`);
      continue;
    }

    // Renewal window: if still actively verified, extend from the current
    // expiry so paid time is never lost; otherwise start now.
    const stillActive = existing && !existing.revoked && existing.expiresAt > now;
    const startAt = stillActive ? existing.expiresAt : now;
    const expiresAt = startAt + PERIOD_SECS;

    // Passed every check — sign and publish the grant. Its content mirrors
    // buildVerifyGrantEvent so parseVerificationGrant accepts it.
    try {
      const unsigned = {
        kind: KIND,
        created_at: now,
        tags: [
          ['d', GRANT_D_PREFIX + biz],
          ['t', GRANT_TAG],
          ['p', biz],
          ['fee', claim.txid],
          ['alt', 'BCHNostr verified business'],
        ],
        content: JSON.stringify({
          businessPubkey: biz,
          issuedBy: grantPubkey,
          startAt,
          expiresAt,
          txid: claim.txid,
          revoked: false,
          issuedAt: now,
          amountSats: sats,
          usd: Number(usd.toFixed(2)),
          auto: true,
        }),
      };
      const signed = finalizeEvent(unsigned, sk);
      if (!verifyEvent(signed)) throw new Error('self-verify failed');
      await publishAll(signed);
      usedTxids.add(claim.txid);
      grantByBiz.set(biz, { revoked: false, txid: claim.txid, expiresAt, created_at: now });
      granted++;
      results.push(`GRANTED ${biz.slice(0, 12)} ($${usd.toFixed(2)}, ${stillActive ? 'renewed' : 'new'})`);
    } catch (e) {
      results.push(`error ${biz.slice(0, 10)}: ${e?.message || e}`);
    }
  }

  log(`done — granted ${granted} this run`);
  for (const r of results) log('  ' + r);

  return new Response(JSON.stringify({ granted, feeUsd, results }, null, 2), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

// Netlify scheduled function: run every 2 minutes.
export const config = {
  schedule: '*/2 * * * *',
};
