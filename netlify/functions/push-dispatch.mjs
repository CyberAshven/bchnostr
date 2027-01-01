// ── Web Push: scheduled dispatcher ─────────────────────────────────
// Runs on a Netlify schedule (netlify.toml). Each run:
//   1. Loads subscribed pubkeys from the "push-subs" store.
//   2. Queries relays for new zaps (9735) / replies+mentions (kind 1)
//      referencing those pubkeys since each user's `lastSeen` watermark.
//   3. Sends a Web Push notification to each stored subscription.
//   4. Prunes dead subscriptions (404/410) and advances watermarks.
//
// SELF-CONTAINED: no imports (a failed top-level import 502s the whole
// function on this runtime). Blobs client + Web Push crypto are inlined,
// using only global fetch / crypto / WebSocket / atob.

const RELAYS = [
  'wss://relay.bchnostr.com',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.net',
];
const STORE = 'push-subs';
const MAX_PUBKEYS_PER_RUN = 400;
const PUBKEYS_PER_FILTER = 40;
const RELAY_TIMEOUT_MS = 6000;
const MAX_NOTIFS_PER_USER = 5;
const LOOKBACK_CAP_SECONDS = 3 * 86400;

// Universal env accessor (Node process.env OR Deno Netlify.env). Safe.
function getEnv(name) {
  try {
    if (typeof process !== 'undefined' && process?.env && name in process.env) {
      return process.env[name];
    }
  } catch { /* ignore */ }
  try {
    const N = globalThis.Netlify;
    if (N?.env?.get) return N.env.get(name);
  } catch { /* ignore */ }
  return undefined;
}

// ═══ Inlined Blobs client ═══════════════════════════════════════════
// Context resolution order, most-preferred first:
//   1. event.blobs — the NATIVE, auto-provisioned Blobs context Netlify
//      injects into the Lambda event in Lambda-compatibility mode (v1
//      `export const handler`). Needs NO manually-managed API token.
//   2. NETLIFY_BLOBS_CONTEXT env var (modern-runtime injection).
//   3. NETLIFY_API_TOKEN + site id — fragile manual fallback.
function decodeB64Json(raw) {
  const decoded =
    typeof atob === 'function' ? atob(raw) : Buffer.from(raw, 'base64').toString('utf8');
  return JSON.parse(decoded);
}
function readContext(event) {
  // 1. Native Lambda-mode context (base64 JSON on event.blobs).
  const eventBlobs = event?.blobs;
  if (eventBlobs) {
    try {
      const json = decodeB64Json(eventBlobs);
      const url = json.edgeURL || json.url || json.apiURL;
      const siteID = json.siteID || getEnv('NETLIFY_SITE_ID') || getEnv('SITE_ID');
      if (url && json.token && siteID) return { url, token: json.token, siteID, primary: true, source: 'event.blobs' };
    } catch { /* fall through */ }
  }
  // 2. Modern-runtime env-var context.
  const ctxRaw = getEnv('NETLIFY_BLOBS_CONTEXT');
  if (ctxRaw) {
    try {
      const json = decodeB64Json(ctxRaw);
      const url = json.edgeURL || json.url || json.apiURL;
      if (url && json.token && json.siteID) return { url, token: json.token, siteID: json.siteID, primary: true, source: 'env.NETLIFY_BLOBS_CONTEXT' };
    } catch { /* fall through */ }
  }
  // 3. Manual token fallback.
  const siteID = getEnv('NETLIFY_SITE_ID') || getEnv('SITE_ID') || getEnv('BLOBS_SITE_ID');
  const token =
    getEnv('NETLIFY_BLOBS_TOKEN') || getEnv('NETLIFY_API_TOKEN') ||
    getEnv('NETLIFY_AUTH_TOKEN') || getEnv('BLOBS_TOKEN');
  if (siteID && token) return { url: 'https://api.netlify.com', token, siteID, primary: false, source: 'manual-token' };
  throw new Error(`Blobs not configured: eventBlobs=${Boolean(eventBlobs)}, CONTEXT=${Boolean(ctxRaw)}, siteID=${Boolean(siteID)}, token=${Boolean(token)}`);
}
function openStore(event) {
  const ctx = readContext(event);
  const root = ctx.primary
    ? `${ctx.url}/${ctx.siteID}/${STORE}`
    : `${ctx.url}/api/v1/blobs/${ctx.siteID}/${STORE}`;
  const authHeaders = { authorization: `Bearer ${ctx.token}` };
  return {
    source: ctx.source,
    async getJSON(key) {
      const res = await fetch(`${root}/${encodeURIComponent(key)}`, { headers: authHeaders });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Blobs get ${res.status}`);
      const text = await res.text();
      if (!text) return null;
      try { return JSON.parse(text); } catch { return null; }
    },
    async setJSON(key, value) {
      const res = await fetch(`${root}/${encodeURIComponent(key)}`, {
        method: 'PUT', headers: { ...authHeaders, 'content-type': 'application/json' }, body: JSON.stringify(value),
      });
      if (!res.ok) throw new Error(`Blobs set ${res.status}`);
    },
    async delete(key) {
      const res = await fetch(`${root}/${encodeURIComponent(key)}`, { method: 'DELETE', headers: authHeaders });
      if (!res.ok && res.status !== 404) throw new Error(`Blobs delete ${res.status}`);
    },
    async listKeys() {
      const res = await fetch(`${root}?prefix=`, { headers: authHeaders });
      if (!res.ok) throw new Error(`Blobs list ${res.status}`);
      const data = await res.json().catch(() => ({}));
      return (data.blobs || []).map((b) => b.key).filter(Boolean);
    },
  };
}

// ═══ Inlined Web Push (VAPID + RFC 8291 aes128gcm) ══════════════════
const _crypto = globalThis.crypto;
function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  s += '='.repeat(s.length % 4 ? 4 - (s.length % 4) : 0);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64url(bytes) {
  let bin = '';
  const b = new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const _utf8 = (s) => new TextEncoder().encode(s);
function _concat(...arrs) {
  let len = 0; for (const a of arrs) len += a.length;
  const out = new Uint8Array(len); let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}
async function importVapidKey(privB64, pubB64) {
  const d = b64urlToBytes(privB64);
  const pub = b64urlToBytes(pubB64);
  const jwk = { kty: 'EC', crv: 'P-256', d: bytesToB64url(d), x: bytesToB64url(pub.slice(1, 33)), y: bytesToB64url(pub.slice(33, 65)), ext: true };
  return _crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}
async function makeVapidJwt(aud, sub, key, pubB64) {
  const now = Math.floor(Date.now() / 1000);
  const h = bytesToB64url(_utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const p = bytesToB64url(_utf8(JSON.stringify({ aud, exp: now + 12 * 3600, sub })));
  const input = `${h}.${p}`;
  const sig = await _crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, _utf8(input));
  return `${input}.${bytesToB64url(new Uint8Array(sig))}`;
}
async function hkdf(salt, ikm, info, len) {
  const k = await _crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await _crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
async function encryptPayload(payload, p256dhB64, authB64) {
  const clientPub = b64urlToBytes(p256dhB64);
  const authSecret = b64urlToBytes(authB64);
  const plaintext = typeof payload === 'string' ? _utf8(payload) : payload;
  const serverKeys = await _crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const serverPub = new Uint8Array(await _crypto.subtle.exportKey('raw', serverKeys.publicKey));
  const clientKey = await _crypto.subtle.importKey('raw', clientPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await _crypto.subtle.deriveBits({ name: 'ECDH', public: clientKey }, serverKeys.privateKey, 256));
  const salt = _crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(authSecret, shared, _concat(_utf8('WebPush: info\0'), clientPub, serverPub), 32);
  const cek = await hkdf(salt, ikm, _utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, _utf8('Content-Encoding: nonce\0'), 12);
  const padded = _concat(plaintext, new Uint8Array([0x02]));
  const aesKey = await _crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ct = new Uint8Array(await _crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded));
  return _concat(salt, new Uint8Array([0x00, 0x00, 0x10, 0x00]), new Uint8Array([serverPub.length]), serverPub, ct);
}
async function sendWebPush(subscription, payloadString, vapid) {
  const url = new URL(subscription.endpoint);
  const aud = `${url.protocol}//${url.host}`;
  const key = await importVapidKey(vapid.privateKey, vapid.publicKey);
  const jwt = await makeVapidJwt(aud, vapid.subject, key, vapid.publicKey);
  const body = await encryptPayload(payloadString, subscription.keys.p256dh, subscription.keys.auth);
  const res = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      TTL: '2419200',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
    },
    body,
  });
  return { statusCode: res.status };
}

// ═══ Handler ════════════════════════════════════════════════════════
// Invoked over HTTP at /api/push-run (routed in public/_redirects).
// Driven by a client-side heartbeat while the app is open, since Netlify
// cron registration is unreliable through this deploy path.
//
// RUNTIME (confirmed by production error logs): this deploy loads .mjs
// functions through the LEGACY AWS-Lambda runtime, which resolves the
// handler by NAME (`export const handler`) and invokes it as
// `(event) => { statusCode, headers, body }`. Two consequences that broke
// push delivery here previously:
//   1. Exporting only `default` crashes at load with
//      "Runtime.HandlerNotFound - <fn>.handler is undefined". So a named
//      `handler` export is REQUIRED.
//   2. The named handler MUST return `{ statusCode, body }`, NOT a Web
//      `Response`. The original dispatcher's `handler` returned a
//      `Response` (via resp()), which the runtime couldn't serialize —
//      that is what 502'd /api/push-run on every heartbeat.
// So runDispatch now returns a plain `{ status, body }` object and the
// named `handler` below adapts it to the legacy shape.
async function runDispatch(event) {
  const publicKey = (getEnv('VAPID_PUBLIC_KEY') || '').trim();
  const privateKey = (getEnv('VAPID_PRIVATE_KEY') || '').trim();
  const subject = getEnv('VAPID_SUBJECT') || 'mailto:admin@bchnostr.com';
  if (!publicKey || !privateKey) return resp(503, { error: 'VAPID keys not configured' });
  const vapid = { publicKey, privateKey, subject };

  let store;
  try { store = openStore(event); }
  catch (err) { return resp(503, { error: 'Subscription storage unavailable', detail: String(err) }); }

  let keys;
  try { keys = (await store.listKeys()).slice(0, MAX_PUBKEYS_PER_RUN); }
  catch (err) { return resp(500, { error: 'Failed to list subscriptions', detail: String(err) }); }
  if (keys.length === 0) return resp(200, { ok: true, message: 'No subscribers.', storeSource: store.source });

  const now = Math.floor(Date.now() / 1000);
  const users = [];
  for (const key of keys) {
    try {
      const rec = await store.getJSON(key);
      if (!rec || !Array.isArray(rec.subscriptions) || rec.subscriptions.length === 0) continue;
      const since = Math.max(rec.lastSeen ?? now, now - LOOKBACK_CAP_SECONDS);
      users.push({ pubkey: key, since, record: rec });
    } catch { /* skip */ }
  }
  if (users.length === 0) return resp(200, { ok: true, message: 'No active subscriptions.' });

  const globalSince = Math.min(...users.map((u) => u.since));
  const events = await fetchEvents(users.map((u) => u.pubkey), globalSince);

  const perUser = new Map();
  for (const u of users) perUser.set(u.pubkey, []);
  for (const ev of events) {
    if (!ev || typeof ev.created_at !== 'number') continue;
    for (const { pubkey, notif } of notificationTargets(ev)) {
      const bucket = perUser.get(pubkey);
      if (bucket) bucket.push({ created_at: ev.created_at, notif });
    }
  }

  let sent = 0, pruned = 0;
  const summaries = [];
  for (const u of users) {
    const items = (perUser.get(u.pubkey) || [])
      .filter((x) => x.created_at > u.since)
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, MAX_NOTIFS_PER_USER);
    let newWatermark = now;
    if (items.length > 0) {
      newWatermark = Math.max(now, ...items.map((i) => i.created_at));
      const notif = items.length === 1
        ? items[0].notif
        : { title: 'BCHNostr', body: `You have ${items.length} new notifications`, url: '/notifications', tag: `digest:${now}` };
      const payload = JSON.stringify(notif);
      const liveSubs = [];
      for (const sub of u.record.subscriptions) {
        try {
          const { statusCode } = await sendWebPush(sub, payload, vapid);
          if (statusCode === 404 || statusCode === 410) { pruned++; }
          else { liveSubs.push(sub); if (statusCode >= 200 && statusCode < 300) sent++; }
        } catch { liveSubs.push(sub); }
      }
      try {
        if (liveSubs.length === 0) await store.delete(u.pubkey);
        else await store.setJSON(u.pubkey, { subscriptions: liveSubs, lastSeen: newWatermark });
      } catch { /* best effort */ }
      summaries.push({ pubkey: u.pubkey.slice(0, 8), notified: items.length });
    } else {
      try { await store.setJSON(u.pubkey, { subscriptions: u.record.subscriptions, lastSeen: newWatermark }); }
      catch { /* best effort */ }
    }
  }

  return resp(200, { ok: true, storeSource: store.source, users: users.length, candidateEvents: events.length, sent, pruned, summaries });
}

// ── Legacy runtime handler (event → { statusCode, headers, body }) ──
// This is the export the runtime actually invokes (resolved by name). It
// MUST return the legacy shape, not a Web Response.
export const handler = async (event) => {
  // Pass the Lambda event through so openStore can read the native
  // event.blobs context (no manual token needed).
  const { status, body } = await runDispatch(event);
  return {
    statusCode: status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
};

// Modern-runtime fallback, harmless when the legacy runtime is in effect.
// No event.blobs here (Request-based); falls through to env-var/token path.
export default async function modernHandler() {
  const { status, body } = await runDispatch();
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function notificationTargets(ev) {
  const out = [];
  const pTags = ev.tags?.filter((t) => t[0] === 'p' && t[1]) || [];
  const eTags = ev.tags?.filter((t) => t[0] === 'e' && t[1]) || [];
  if (ev.kind === 9735) {
    const recipient = pTags[0]?.[1];
    if (!recipient) return out;
    const amountTag = ev.tags.find((t) => t[0] === 'amount');
    const sats = amountTag ? Math.round(Number(amountTag[1]) / 1000) || Number(amountTag[1]) : 0;
    out.push({ pubkey: recipient, notif: {
      title: '\u26A1 You got zapped!',
      body: sats > 0 ? `You received ${sats.toLocaleString()} sats` : 'You received a tip',
      url: '/notifications', tag: `zap:${ev.id}`,
    } });
    return out;
  }
  if (ev.kind === 1) {
    const hasReply = eTags.length > 0;
    for (const t of pTags) {
      const recipient = t[1];
      if (recipient === ev.pubkey) continue;
      const snippet = (ev.content || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      out.push({ pubkey: recipient, notif: hasReply
        ? { title: '\uD83D\uDCAC New reply', body: snippet || 'Someone replied to you', url: '/notifications', tag: `reply:${ev.id}` }
        : { title: '\uD83D\uDCE3 You were mentioned', body: snippet || 'Someone mentioned you', url: '/notifications', tag: `mention:${ev.id}` },
      });
    }
  }
  return out;
}

async function fetchEvents(pubkeys, since) {
  const byId = new Map();
  const chunks = [];
  for (let i = 0; i < pubkeys.length; i += PUBKEYS_PER_FILTER) chunks.push(pubkeys.slice(i, i + PUBKEYS_PER_FILTER));
  const filters = [];
  for (const chunk of chunks) {
    filters.push({ kinds: [9735], '#p': chunk, since, limit: 200 });
    filters.push({ kinds: [1], '#p': chunk, since, limit: 200 });
  }
  await Promise.all(RELAYS.map((url) => queryRelay(url, filters, byId)));
  return [...byId.values()];
}

function queryRelay(url, filters, byId) {
  return new Promise((resolve) => {
    let ws, done = false;
    const subId = 'push-' + Math.random().toString(36).slice(2, 10);
    const finish = () => { if (done) return; done = true; clearTimeout(timer); try { ws?.close(); } catch { /* noop */ } resolve(); };
    const timer = setTimeout(finish, RELAY_TIMEOUT_MS);
    try { ws = new WebSocket(url); } catch { clearTimeout(timer); return resolve(); }
    ws.onopen = () => { try { ws.send(JSON.stringify(['REQ', subId, ...filters])); } catch { finish(); } };
    ws.onmessage = (event) => {
      let msg;
      try {
        const data = typeof event.data === 'string' ? event.data : event.data?.toString?.() || '';
        msg = JSON.parse(data);
      } catch { return; }
      if (!Array.isArray(msg)) return;
      if (msg[0] === 'EVENT' && msg[1] === subId && msg[2]?.id) byId.set(msg[2].id, msg[2]);
      else if (msg[0] === 'EOSE' && msg[1] === subId) finish();
    };
    ws.onerror = () => finish();
    ws.onclose = () => finish();
  });
}

// Plain result object (NOT a Web Response) so both the legacy `handler`
// and the modern `default` above can adapt it to their respective shapes.
function resp(status, body) {
  return { status, body };
}

// NOTE: no `export const config`. `config.path` routing is not honoured by
// the legacy runtime this deploy uses; /api/push-run is routed to this
// function via public/_redirects instead.
