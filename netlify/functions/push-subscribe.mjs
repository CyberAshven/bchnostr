// ── Web Push: subscribe / unsubscribe endpoint ─────────────────────
// POST /api/push-subscribe
//   { pubkey, subscription, action: "subscribe" }   → store
//   { pubkey, action: "unsubscribe" }               → remove
//
// SELF-CONTAINED: no imports at all (not even relative). The site's
// function runtime 502s if a top-level import fails to resolve, so the
// Netlify Blobs client is inlined here and uses only global fetch/atob.
//
// RUNTIME (confirmed by production error logs): the LEGACY AWS-Lambda
// runtime resolves the handler by NAME (`export const handler`, invoked as
// `(event) => { statusCode, headers, body }`). Exporting only `default`
// crashes at load with "Runtime.HandlerNotFound". The named `handler`
// export below is therefore REQUIRED. Routing is via public/_redirects.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  ...CORS_HEADERS,
};
const STORE = 'push-subs';

// Universal env accessor — tries EVERY source and returns the first
// non-empty hit. Does not short-circuit on an existing-but-partial
// process.env (the modern runtime shims process.env without user vars).
function getEnv(name) {
  // Source 1: Node process.env
  try {
    const v = globalThis.process?.env?.[name];
    if (v) return v;
  } catch { /* ignore */ }
  // Source 2: Deno-style Netlify.env
  try {
    const g = globalThis.Netlify?.env?.get?.(name);
    if (g) return g;
  } catch { /* ignore */ }
  return undefined;
}

function envNames() {
  const set = new Set();
  try { for (const k of Object.keys(globalThis.process?.env || {})) set.add(k); } catch { /* ignore */ }
  try {
    const obj = globalThis.Netlify?.env?.toObject?.();
    if (obj) for (const k of Object.keys(obj)) set.add(k);
  } catch { /* ignore */ }
  return [...set];
}

// ── Inlined dependency-free Netlify Blobs client ───────────────────
//
// Context resolution order, most-preferred first:
//   1. event.blobs — the NATIVE, auto-provisioned Blobs context that
//      Netlify injects into the Lambda event in Lambda-compatibility mode
//      (this deploy uses v1 `export const handler`, so the context is NOT
//      set as the NETLIFY_BLOBS_CONTEXT env var — it rides on the event).
//      This is what `connectLambda(event)` reads in @netlify/blobs. Using
//      it means storage auth needs NO manually-managed API token.
//   2. NETLIFY_BLOBS_CONTEXT env var — the modern-runtime injection point.
//   3. NETLIFY_API_TOKEN + site id — manual fallback (fragile: breaks if
//      the token is rotated/revoked). Kept only as a last resort.
function decodeB64Json(raw) {
  const decoded =
    typeof atob === 'function' ? atob(raw) : Buffer.from(raw, 'base64').toString('utf8');
  return JSON.parse(decoded);
}
function readContext(event) {
  // 1. Native Lambda-mode context, delivered on event.blobs (base64 JSON).
  const eventBlobs = event?.blobs;
  if (eventBlobs) {
    try {
      const json = decodeB64Json(eventBlobs);
      const url = json.edgeURL || json.url || json.apiURL;
      const siteID = json.siteID || getEnv('NETLIFY_SITE_ID') || getEnv('SITE_ID');
      if (url && json.token && siteID) {
        return { url, token: json.token, siteID, primary: true };
      }
    } catch { /* fall through */ }
  }

  // 2. Modern-runtime env-var context.
  const ctxRaw = getEnv('NETLIFY_BLOBS_CONTEXT');
  if (ctxRaw) {
    try {
      const json = decodeB64Json(ctxRaw);
      const url = json.edgeURL || json.url || json.apiURL;
      if (url && json.token && json.siteID) {
        return { url, token: json.token, siteID: json.siteID, primary: true };
      }
    } catch { /* fall through */ }
  }

  // 3. Manual token fallback.
  const siteID = getEnv('NETLIFY_SITE_ID') || getEnv('SITE_ID') || getEnv('BLOBS_SITE_ID');
  const token =
    getEnv('NETLIFY_BLOBS_TOKEN') || getEnv('NETLIFY_API_TOKEN') ||
    getEnv('NETLIFY_AUTH_TOKEN') || getEnv('BLOBS_TOKEN');
  if (siteID && token) return { url: 'https://api.netlify.com', token, siteID, primary: false };
  // Include what THIS function's runtime can actually see (names only).
  const visible = envNames().filter((k) => /SITE_ID|TOKEN|BLOBS|VAPID/i.test(k)).sort();
  throw new Error(
    `Blobs not configured: eventBlobs=${Boolean(eventBlobs)}, CONTEXT=${Boolean(ctxRaw)}, ` +
    `siteID=${Boolean(siteID)}, token=${Boolean(token)}, ` +
    `hasProcessEnv=${Boolean(globalThis.process?.env)}, ` +
    `hasNetlifyEnv=${Boolean(globalThis.Netlify?.env)}, visibleNames=[${visible.join(',')}]`
  );
}
function openStore(event) {
  const ctx = readContext(event);
  const root = ctx.primary
    ? `${ctx.url}/${ctx.siteID}/${STORE}`
    : `${ctx.url}/api/v1/blobs/${ctx.siteID}/${STORE}`;
  const authHeaders = { authorization: `Bearer ${ctx.token}` };
  return {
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
        method: 'PUT',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify(value),
      });
      if (!res.ok) throw new Error(`Blobs set ${res.status}`);
    },
    async delete(key) {
      const res = await fetch(`${root}/${encodeURIComponent(key)}`, { method: 'DELETE', headers: authHeaders });
      if (!res.ok && res.status !== 404) throw new Error(`Blobs delete ${res.status}`);
    },
  };
}

// ── Core logic (runtime-agnostic) ──────────────────────────────────
async function process(payload, event) {
  const { pubkey, action } = payload || {};
  if (!pubkey || typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(pubkey)) {
    return { status: 400, body: { error: 'A valid hex pubkey is required.' } };
  }

  let store;
  try {
    store = openStore(event);
  } catch (err) {
    return { status: 503, body: { error: 'Subscription storage unavailable.', detail: String(err) } };
  }

  try {
    const now = Math.floor(Date.now() / 1000);
    const existing = (await store.getJSON(pubkey)) || { subscriptions: [], lastSeen: now };
    const subs = Array.isArray(existing.subscriptions) ? existing.subscriptions : [];

    if (action === 'unsubscribe') {
      const endpoint = payload?.subscription?.endpoint;
      const next = endpoint ? subs.filter((s) => s?.endpoint !== endpoint) : [];
      if (next.length === 0) await store.delete(pubkey);
      else await store.setJSON(pubkey, { subscriptions: next, lastSeen: existing.lastSeen ?? now });
      return { status: 200, body: { ok: true, count: next.length } };
    }

    const subscription = payload?.subscription;
    if (!subscription || !subscription.endpoint) {
      return { status: 400, body: { error: 'A push subscription with an endpoint is required.' } };
    }
    const deduped = subs.filter((s) => s?.endpoint !== subscription.endpoint);
    deduped.push(subscription);
    await store.setJSON(pubkey, { subscriptions: deduped, lastSeen: now });
    return { status: 200, body: { ok: true, count: deduped.length } };
  } catch (err) {
    return { status: 500, body: { error: 'Storage operation failed.', detail: String(err) } };
  }
}

// ── Legacy runtime handler (event → { statusCode, headers, body }) ──
// This is the export the runtime actually invokes (resolved by name).
export const handler = async (event) => {
  const method = event?.httpMethod || 'POST';
  if (method === 'OPTIONS') return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  if (method !== 'POST') {
    return { statusCode: 405, headers: JSON_HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };
  }
  let payload;
  try { payload = JSON.parse(event?.body || '{}'); }
  catch { return { statusCode: 400, headers: JSON_HEADERS, body: JSON.stringify({ error: 'Invalid JSON body' }) }; }
  // Pass the Lambda event through so openStore can read the native
  // event.blobs context (no manual token needed).
  const { status, body } = await process(payload, event);
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(body) };
};

// Also expose a modern-runtime default as a harmless fallback in case
// Netlify ever loads this through the Request/Response runtime.
export default async function modernHandler(request) {
  if (request.method === 'OPTIONS') return new Response('', { status: 204, headers: CORS_HEADERS });
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: JSON_HEADERS });
  }
  let payload;
  try { payload = await request.json(); }
  catch { return new Response(JSON.stringify({ error: 'Invalid JSON body' }), { status: 400, headers: JSON_HEADERS }); }
  const { status, body } = await process(payload);
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}
