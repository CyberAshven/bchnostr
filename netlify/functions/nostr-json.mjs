// ── Dynamic NIP-05 directory ──────────────────────────────────────
//
// Serves /.well-known/nostr.json for the BCHNostr paid verified badge.
//
// ══════════════════════════════════════════════════════════════════
//  WHY THIS IS DELIBERATELY MINIMAL
// ══════════════════════════════════════════════════════════════════
//
// A previous version pulled operator-signed grant events live from the
// relays so verification could be granted without a redeploy. To verify
// those events it used a top-level `await import('nostr-tools')` and
// `node:crypto`, and opened several WebSockets per request.
//
// On this host that combination made the function 502 on EVERY request —
// the top-level await / import failed at MODULE LOAD, before any handler
// try/catch could run, so the directory was completely unreachable and
// every verified badge silently vanished (even though the static
// baseline file was fine).
//
// This version has ZERO load-time dependencies: no imports, no top-level
// await, no crypto, no sockets. It simply serves the hand-maintained
// baseline file (produced by the recovery tool in Settings), which is the
// authoritative list. Granting a new verification therefore requires
// updating nostr-baseline.json and redeploying — a deliberate, safe
// trade: a directory that always works beats one that can 502.
//
// TRUST MODEL: the baseline is operator-controlled (it ships in the
// deploy), so everything it lists is trusted by construction. No
// user-signed self-claims are ever honoured here.

const NAME_RE = /^[a-z0-9_.-]+$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** Edge cache seconds. Short, so a redeploy of the baseline shows quickly. */
const CACHE_SECONDS = 60;

/**
 * Load the hand-maintained baseline. Tries several origins so an empty
 * `URL` env var can't blank the directory. Never throws.
 */
async function fetchBaseline(origins) {
  for (const origin of origins) {
    if (!origin) continue;
    try {
      const res = await fetch(`${origin}/.well-known/nostr-baseline.json`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const names = json?.names;
      if (!names || typeof names !== 'object' || Array.isArray(names)) continue;

      const out = {};
      for (const [rawName, rawPubkey] of Object.entries(names)) {
        if (typeof rawPubkey !== 'string') continue;
        const name = rawName.trim().toLowerCase();
        const pubkey = rawPubkey.trim().toLowerCase();
        if (!name || !NAME_RE.test(name) || !HEX64.test(pubkey)) continue;
        out[name] = pubkey;
      }
      if (Object.keys(out).length > 0) return out;
    } catch {
      // Try the next candidate origin.
    }
  }
  return {};
}

export default async function handler(request) {
  let names = {};
  try {
    const url = new URL(request.url);

    const origins = [
      process.env.URL,
      process.env.DEPLOY_PRIME_URL,
      url.origin,
      'https://bchnostr.com',
    ].filter(Boolean);

    names = await fetchBaseline(origins).catch(() => ({}));

    // NIP-05 allows `?name=` for a single lookup.
    const requested = url.searchParams.get('name');
    if (requested) {
      const name = requested.trim().toLowerCase();
      names = names[name] ? { [name]: names[name] } : {};
    }

    return new Response(JSON.stringify({ names }, null, 2), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': '*',
        'cache-control': `public, max-age=60, s-maxage=${CACHE_SECONDS}`,
        'x-nip05-source': `baseline:${Object.keys(names).length}`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    // Last resort: never a 502. Serve whatever we have with a valid 200.
    return new Response(JSON.stringify({ names }, null, 2), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=30, s-maxage=30',
        'x-nip05-source': 'error-fallback',
        'x-nip05-error': String(err && err.message ? err.message : err).slice(0, 120),
        'x-content-type-options': 'nosniff',
      },
    });
  }
}

// Routing is handled by the forced rule in public/_redirects rather than
// `config.path`. A static file at /.well-known/nostr.json would otherwise
// shadow this function, and we keep that file as a fallback for hosts
// where these functions don't run.
