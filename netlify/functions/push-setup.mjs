// ── Web Push: setup endpoint ───────────────────────────────────────
// GET /api/push-setup  →  { publicKey: "<VAPID public key>" }
//
// The client calls this before subscribing so it can pass the VAPID
// public key to pushManager.subscribe(). The PRIVATE key is never sent
// to the browser — it only lives in the dispatch function.
//
// RUNTIME (confirmed by production error logs): this site loads .mjs
// functions through the LEGACY AWS-Lambda runtime, which resolves the
// handler by NAME: it looks for `export const handler` and invokes it as
// `(event) => { statusCode, headers, body }`. A function that exports only
// `export default` crashes at load with:
//   "Runtime.HandlerNotFound - <fn>.handler is undefined or not exported".
// So the named `handler` export is REQUIRED here. Routing is done in
// public/_redirects (/api/push-setup -> this function); `config.path` is
// NOT honoured by this runtime, so it is not used.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

// Universal env accessor — works whether the runtime exposes Node's
// `process.env` or Deno-style `Netlify.env`. Never throws.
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

function allEnv() {
  try {
    if (typeof process !== 'undefined' && process?.env) return { ...process.env };
  } catch { /* ignore */ }
  try {
    const N = globalThis.Netlify;
    if (N?.env?.toObject) return N.env.toObject();
  } catch { /* ignore */ }
  return {};
}

// Build a SAFE diagnostic of which relevant env var NAMES the function
// can see — names only, never values. Helps verify storage config.
function envDiagnostic() {
  const names = Object.keys(allEnv());
  const has = (n) => (getEnv(n) ? true : false);
  return {
    // Which env var NAMES containing these substrings exist (names only):
    matchingNames: names
      .filter((k) => /VAPID|SITE_ID|TOKEN|BLOBS/i.test(k))
      .sort(),
    // Does the function see a usable site ID / token / blobs context?
    seesSiteId: has('NETLIFY_SITE_ID') || has('SITE_ID') || has('BLOBS_SITE_ID'),
    seesToken:
      has('NETLIFY_API_TOKEN') || has('NETLIFY_AUTH_TOKEN') ||
      has('NETLIFY_BLOBS_TOKEN') || has('BLOBS_TOKEN'),
    seesBlobsContext: has('NETLIFY_BLOBS_CONTEXT'),
    totalEnvVarsVisible: names.length,
  };
}

function buildResponse() {
  const publicKey = (getEnv('VAPID_PUBLIC_KEY') || '').trim();

  if (!publicKey) {
    return {
      status: 503,
      body: {
        error: 'VAPID public key not configured on server.',
        diagnostic: envDiagnostic(),
      },
    };
  }

  // Success — still include the safe diagnostic so we can confirm the
  // storage vars (site id / token / blobs context) are visible.
  return { status: 200, body: { publicKey, diagnostic: envDiagnostic() } };
}

// ── Legacy runtime handler (event → { statusCode, headers, body }) ──
// This is the export the runtime actually invokes (resolved by name).
export const handler = async (event) => {
  const method = event?.httpMethod || 'GET';
  if (method === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }
  const { status, body } = buildResponse();
  return {
    statusCode: status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
    body: JSON.stringify(body),
  };
};

// Also expose a modern-runtime default in case Netlify ever loads this
// through the Request/Response runtime. Harmless when the legacy runtime
// (which uses `handler` above) is in effect.
export default async function modernHandler(request) {
  if (request.method === 'OPTIONS') {
    return new Response('', { status: 204, headers: CORS_HEADERS });
  }
  const { status, body } = buildResponse();
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}
