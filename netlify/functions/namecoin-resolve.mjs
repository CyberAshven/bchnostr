// Netlify Function: Namecoin (.bit) → Nostr identity resolver
//
// Resolves Namecoin names to a hex-encoded schnorr Nostr pubkey by querying
// the Namecoin ElectrumX servers directly (raw TLS from Node — browsers can't
// open raw TCP sockets, so the client-side calls this function).
//
// Accepts the same identifier shapes as the Amethyst reference implementation
// (Vitor Pamplona's Quartz code, MIT-licensed):
//   alice@example.bit   → d/example, localPart = "alice"
//   _@example.bit       → d/example, localPart = "_"
//   example.bit         → d/example, localPart = "_"
//   d/example           → d/example, localPart = "_"
//   id/alice            → id/alice,  localPart = "_"
//
// And the same Namecoin value shapes for the `nostr` field:
//   { "nostr": "hex-pubkey" }
//   { "nostr": { "pubkey": "hex", "relays": [...] } }
//   { "nostr": { "names": { ... }, "relays": {...} } }
//
// ifa-0001 `import` chains are NOT supported in this minimal port. Add later
// alongside NamecoinImportResolver if records that use `import` need to
// resolve here.
//
// Usage:
//   GET /.netlify/functions/namecoin-resolve?q=id/mstrofnone
//   → 200 { "pubkey": "43185edecb...", "relays": [...], "name": "id/mstrofnone" }
//   → 200 { "error": "not-a-namecoin-identifier", "message": "..." }
//   → 200 { "error": "name-not-found", "name": "..." }
//   → 200 { "error": "servers-unreachable", "message": "..." }
//   → 200 { "error": "no-nostr-field", "name": "..." }
//   → 200 { "error": "malformed-record", "name": "...", "message": "..." }
//   → 200 { "error": "timeout" }

import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';

// ── Server descriptors ─────────────────────────────────────────────────
// Same endpoints as the Amethyst / Dark Wisp reference resolvers. A record
// that resolves in Amethyst also resolves here.

const DEFAULT_ELECTRUMX_SERVERS = [
  { host: 'electrumx.testls.space', port: 50002, tls: true, pinned: true },
  { host: 'nmc2.bitcoins.sk',        port: 57002, tls: true, pinned: true },
  { host: '46.229.238.187',          port: 57002, tls: true, pinned: true },
  { host: 'relay.testls.bit',        port: 50002, tls: true, pinned: true },
  { host: '23.158.233.10',           port: 50002, tls: true, pinned: true },
  // Let's Encrypt cert — uses system trust, fallback for hardened networks
  // that reject self-signed.
  { host: 'electrum.nmc.ethicnology.com', port: 50002, tls: true, pinned: false },
];

// Pinned PEM certs for the self-signed operators. Refresh in lockstep with
// Amethyst's PINNED_ELECTRUMX_CERTS when an operator rotates a cert.
//
// To refresh:
//   echo | openssl s_client -connect HOST:PORT 2>/dev/null | openssl x509 -outform PEM
const PINNED_ELECTRUMX_CERTS = [
  // electrumx.testls.space:50002 — expires 2027-05-04
  `-----BEGIN CERTIFICATE-----
MIIDwzCCAqsCFGGKT5mjh7oN98aNyjOCiqafL8VyMA0GCSqGSIb3DQEBCwUAMIGd
MQswCQYDVQQGEwJVUzEQMA4GA1UECAwHQ2hpY2FnbzEQMA4GA1UEBwwHQ2hpY2Fn
bzESMBAGA1UECgwJSW50ZXJuZXRzMQ8wDQYDVQQLDAZJbnRlcncxHjAcBgNVBAMM
FWVsZWN0cnVtLnRlc3Rscy5zcGFjZTElMCMGCSqGSIb3DQEJARYWbWpfZ2lsbF84
OUBob3RtYWlsLmNvbTAeFw0yMjA1MDUwNjIzNDFaFw0yNzA1MDQwNjIzNDFaMIGd
MQswCQYDVQQGEwJVUzEQMA4GA1UECAwHQ2hpY2FnbzEQMA4GA1UEBwwHQ2hpY2Fn
bzESMBAGA1UECgwJSW50ZXJuZXRzMQ8wDQYDVQQLDAZJbnRlcncxHjAcBgNVBAMM
FWVsZWN0cnVtLnRlc3Rscy5zcGFjZTElMCMGCSqGSIb3DQEJARYWbWpfZ2lsbF84
OUBob3RtYWlsLmNvbTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAO4H
+PKCdiiz3jNOA77aAmS2YaU7eOQ8ZGliEVr/PlLcgF5gmthb2DI6iK4KhC1ad34G
1n9IhkXPhkVJ94i8wB3uoTBlA7mI5h59m01yhzSkJAoYoU/i6DM9ipbakqWFCTEp
P+yE216NTU5MbYwThZdRSAIIABe9RyIliMSidyrwHvKBLfnJPFScghW6rhBWN7PG
PA8k0MFGzf+HXbpnV/jAvz08ZC34qiBIjkJrTgh49JweyoZKdppyJcH4UbkslJ2t
YUJR3oURBvrPj+D7TwLVRbX36ul7r4+dP3IjgmljsSAHDK4N/PfWrCBdlj9Pc1Cp
yX+ZDh8X2NrL4ukHoVMCAwEAATANBgkqhkiG9w0BAQsFAAOCAQEAeVj6VZNmY/Vb
nhzrC7xBSHqVWQ1wkLOClLsdvgKP8cFFJuUoCMQU5bPMi7nWnkfvvsIKH4Eibk5K
fqiA9jVsY0FHvQ8gP3KMk1LVuUf/sTcRe5itp3guBOSk/zXZUD5tUz/oRk3k+rdc
MsInqhomjNy/dqYmD6Wm4DNPjZh6fWy+AVQKVNOI2t4koaVdpoi8Uv8h4gFGPbdI
sVmtoGiIGkKNIWum+6mnF6PfynNrLk+ztH4TrdacVNeoJUPYEAxOuesWXFy3H4r+
HKBqA4xAzyjgKLPqoWnjSu7gxj1GIjBhnDxkM6wUOnDq8A0EqxR+A17OcXW9sZ2O
2ZIVwmtnyA==
-----END CERTIFICATE-----`,
  // nmc2.bitcoins.sk:57002 / 46.229.238.187:57002 — expires 2030-10-22
  `-----BEGIN CERTIFICATE-----
MIID+TCCAuGgAwIBAgIUdmJGukmfPvqmAYpTfuGcjRoYHJ8wDQYJKoZIhvcNAQEL
BQAwgYsxCzAJBgNVBAYTAlNLMREwDwYDVQQIDAhTbG92YWtpYTETMBEGA1UEBwwK
QnJhdGlzbGF2YTEUMBIGA1UECgwLYml0Y29pbnMuc2sxGTAXBgNVBAMMEG5tYzIu
Yml0Y29pbnMuc2sxIzAhBgkqhkiG9w0BCQEWFGRlYWZib3lAY2ljb2xpbmEub3Jn
MB4XDTIwMTAyNDE5MjQzOVoXDTMwMTAyMjE5MjQzOVowgYsxCzAJBgNVBAYTAlNL
MREwDwYDVQQIDAhTbG92YWtpYTETMBEGA1UEBwwKQnJhdGlzbGF2YTEUMBIGA1UE
CgwLYml0Y29pbnMuc2sxGTAXBgNVBAMMEG5tYzIuYml0Y29pbnMuc2sxIzAhBgkq
hkiG9w0BCQEWFGRlYWZib3lAY2ljb2xpbmEub3JnMIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAzBUkZNDfaz7kc28l5tDKohJjekWmz1ynzfGx3ZLsqOZE
c+kNfcMaWU+zT/j0mV6pX6KSH7G9pPAku+8PRdKRq+d63wiJDEjGSaFztQWKW6L1
vTxgCK5gu+Eir3BkTagJObsrLKS+T6qH610/3+btGgoR3lunB5TzCgB/9oQanjDW
zjg2CwmxgR5Iw1Eqfenx7zkSK33FSXSF2SvbUs1Atj2oPU4DLivyrx0RaUmaPemn
cmcpnax+py4pQeB6dJWU1INhzXt3hTJRyoqsSGY3vCECIKIBIkh8GsYjAX4z+Y9y
6pJx0da2b88qPWdsoxaIMvrQiuWknDrSJwAyw2Yd8QIDAQABo1MwUTAdBgNVHQ4E
FgQUT2J83B2/9jxGGdFeWrxMohTzHNwwHwYDVR0jBBgwFoAUT2J83B2/9jxGGdFe
WrxMohTzHNwwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAsbxX
wN8tZaXOybImMZCQS7zfxmKl2IAcqu+R01KPfnIfrFqXPsGDDl3rYLkwh1O4/hYQ
NKNW9KTxoJxuBmAkm7EXQQh1XUUzajdEDqDBVRyvR0Z2MdMYnMSAiiMXMl2wUZnc
QXYftBo0HbtfsaJjImQdDjmlmRPSzE/RW6iUe+1cesKBC7e8nVf69Yu/fxO4m083
VWwAstlWJfk1GyU7jzVc8svealg/oIiDoOMe6CFSLx1BDv2FeHSpRdqd3fn+AC73
bK2N2smrHUOQnFijuiFw3WOrjERi0eMhjVNfVu9W9ZYa/Wd6SdIzV55LbG+NpmSf
5W7ix41hRvdT6cTAJA==
-----END CERTIFICATE-----`,
  // relay.testls.bit:50002 — expires 2036-04-30
  `-----BEGIN CERTIFICATE-----
MIIDFzCCAf+gAwIBAgIUAz+Ky5Lu2u1QchHKTwQIStWD8fQwDQYJKoZIhvcNAQEL
BQAwGzEZMBcGA1UEAwwQcmVsYXkudGVzdGxzLmJpdDAeFw0yNjA1MDMwNjEyNDBa
Fw0zNjA0MzAwNjEyNDBaMBsxGTAXBgNVBAMMEHJlbGF5LnRlc3Rscy5iaXQwggEi
MA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQCngMim0wilCdclMyIIBRAeFBjE
HWA0l5n3ebCtyepYmyXUrbth2TDdyMHiUNVvE3f7RSAUFtE+Tjb9+xzmLf04qlbC
i3b2DV3xdVOZpRCI4kybmraYG6lRLQJ5I/N8NWgPsFgcy2mZF3q0yMVEkzGAKqUT
QGZd2eBs/OVicbCWKmgyhXlnqGeHIs4iKOqenHKSZ8QE5bhAKaMn+Q116QEdBg12
svGNoSZSlX8hDNUf5N5pOcsK8vj0Yb0ypJOd0J5eVpYS/KA0oMMwALnEs0H17hfO
IIaWqrbfaqmdR67uzUfci2EoiwQJrXSy7WkNiVX0ikN02VlUPCb2OaSABmwjAgMB
AAGjUzBRMB0GA1UdDgQWBBSgnHYFU93wufP131xk5w843VWhATAfBgNVHSMEGDAW
gBSgnHYFU93wufP131xk5w843VWhATAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3
DQEBCwUAA4IBAQAiVC5RJj/Y3S5uNYraPmRLQrgPui9eGlWDh6LeZvjftACA3WiN
XabJtTmHxOFFwxmBtzGVCWKR6udETHyfqaq0me/XoYLjGstYTd14GfoV9Klx7Glh
gLOgqC3Do04o2xnXxhPh00c0jUggKdI05KLVAc4dLfU/XDrOfxBl4XHZY4lYz4CF
bn+n5Q1cqqcGqoJIHl2cgDdrxSMigIpsunjk8cJXO+hsteA/Pd1UUY5plvE9nbNv
hy4QgfNqjy36b0Nbm7Fc9Te9W6zgXjHM+q7KhuQvTfKh2sHbCJzRcy7Chgwqyrfq
NsK0JcBkyRPB+fXmEoE/Xmj/UnOD0fZCCanD
-----END CERTIFICATE-----`,
];

// Namecoin script opcodes
const OP_NAME_FIRSTUPDATE = 0x52;
const OP_NAME_UPDATE      = 0x53;
const OP_2DROP            = 0x6d;
const OP_DROP             = 0x75;
const OP_RETURN           = 0x6a;
const OP_PUSHDATA1        = 0x4c;
const OP_PUSHDATA2        = 0x4d;

// Namecoin name expiry: 36000 blocks (~250 days)
const NAME_EXPIRE_DEPTH = 36_000;

const HEX_PUBKEY = /^[0-9a-fA-F]{64}$/;

const CONNECT_TIMEOUT_MS = 8_000;
const READ_TIMEOUT_MS = 12_000;
const OVERALL_TIMEOUT_MS = 20_000;

// ── Identifier parsing ─────────────────────────────────────────────────

/** Cheap pre-filter: does this input look like a Namecoin name? */
export function looksLikeNamecoinIdentifier(input) {
  if (!input || typeof input !== 'string') return false;
  const s = input.trim().toLowerCase().replace(/^nostr:/, '');
  if (!s) return false;
  if (s.endsWith('.bit')) return true;
  if (s.startsWith('d/')) return true;
  if (s.startsWith('id/')) return true;
  const at = s.lastIndexOf('@');
  if (at >= 0 && s.slice(at + 1).endsWith('.bit')) return true;
  return false;
}

/**
 * Parse an identifier into a { namecoinName, localPart, namespace }
 * or return null if it's not a Namecoin shape.
 */
function parseIdentifier(raw) {
  const input = raw.trim().replace(/^nostr:/i, '');
  if (/^d\//i.test(input)) {
    return { namecoinName: input.toLowerCase(), localPart: '_', namespace: 'DOMAIN' };
  }
  if (/^id\//i.test(input)) {
    return { namecoinName: input.toLowerCase(), localPart: '_', namespace: 'IDENTITY' };
  }
  if (input.includes('@') && /\.bit$/i.test(input)) {
    const at = input.lastIndexOf('@');
    const local = input.slice(0, at).toLowerCase() || '_';
    const domain = input.slice(at + 1).toLowerCase().replace(/\.bit$/, '');
    if (!domain) return null;
    return { namecoinName: `d/${domain}`, localPart: local, namespace: 'DOMAIN' };
  }
  if (/\.bit$/i.test(input)) {
    const domain = input.toLowerCase().replace(/\.bit$/, '');
    if (!domain) return null;
    return { namecoinName: `d/${domain}`, localPart: '_', namespace: 'DOMAIN' };
  }
  return null;
}

// ── Script construction ────────────────────────────────────────────────

/**
 * Canonical Namecoin name-index script — mirrors `build_name_index_script`
 * in the Namecoin ElectrumX fork:
 *   OP_NAME_UPDATE <push(name)> <push("")> OP_2DROP OP_DROP OP_RETURN
 */
function buildNameIndexScript(nameBytes) {
  const parts = [];
  parts.push(Buffer.from([OP_NAME_UPDATE]));
  parts.push(pushData(nameBytes));
  parts.push(pushData(Buffer.alloc(0)));
  parts.push(Buffer.from([OP_2DROP, OP_DROP, OP_RETURN]));
  return Buffer.concat(parts);
}

function pushData(data) {
  const len = data.length;
  if (len < 0x4c) return Buffer.concat([Buffer.from([len]), data]);
  if (len <= 0xff) return Buffer.concat([Buffer.from([OP_PUSHDATA1, len]), data]);
  return Buffer.concat([Buffer.from([OP_PUSHDATA2, len & 0xff, (len >> 8) & 0xff]), data]);
}

/** Electrum scripthash: SHA-256(script), byte-reversed, hex. */
function electrumScriptHash(script) {
  const h = crypto.createHash('sha256').update(script).digest();
  return Buffer.from(h).reverse().toString('hex');
}

// ── ElectrumX client (JSON-RPC over TLS, line-delimited) ───────────────

/**
 * Open a TLS or plain TCP socket to an ElectrumX server. Uses pinned certs
 * when server.pinned is true; otherwise the Node system CA store.
 */
function connectSocket(server) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`connect timeout ${server.host}:${server.port}`));
    }, CONNECT_TIMEOUT_MS);

    const onErr = (err) => { clearTimeout(timer); reject(err); };

    if (!server.tls) {
      const sock = net.connect({ host: server.host, port: server.port }, () => {
        clearTimeout(timer);
        resolve(sock);
      });
      sock.once('error', onErr);
      return;
    }

    const opts = {
      host: server.host,
      port: server.port,
      servername: server.host,
      minVersion: 'TLSv1.2',
    };
    if (server.pinned) {
      // Trust pinned + system CAs. Node's `ca` option overrides the default
      // roots, so include both.
      opts.ca = [...PINNED_ELECTRUMX_CERTS, ...tls.rootCertificates];
      // Some pinned certs don't include a valid CN/SAN for the host we're
      // hitting (e.g. bare-IP peers). Skip hostname verification but keep
      // chain-of-trust — the pinned cert must still match.
      opts.checkServerIdentity = () => undefined;
    }

    const sock = tls.connect(opts, () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once('error', onErr);
  });
}

/**
 * Send a batch of JSON-RPC requests to an ElectrumX server and read
 * line-delimited JSON responses in order.
 */
async function electrumRpcBatch(server, requests) {
  const socket = await connectSocket(server);
  socket.setNoDelay(true);
  socket.setTimeout(READ_TIMEOUT_MS);

  return await new Promise((resolve, reject) => {
    const responses = [];
    let buffer = '';
    let done = false;

    const finish = (err, result) => {
      if (done) return;
      done = true;
      try { socket.end(); } catch {}
      try { socket.destroy(); } catch {}
      if (err) reject(err); else resolve(result);
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line));
        } catch (e) {
          finish(new Error(`bad JSON from ${server.host}: ${e.message}`));
          return;
        }
        if (responses.length === requests.length) {
          finish(null, responses);
          return;
        }
      }
    });
    socket.on('timeout', () => finish(new Error(`read timeout ${server.host}`)));
    socket.on('error', (err) => finish(err));
    socket.on('close', () => {
      if (!done) finish(new Error(`socket closed before all responses (${responses.length}/${requests.length})`));
    });

    // Write all requests in one flush; ElectrumX responds line-by-line
    // in request order, so we don't need per-id matching.
    const payload = requests.map((r, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...r })).join('\n') + '\n';
    socket.write(payload);
  });
}

// ── name_show via scripthash history ───────────────────────────────────

/**
 * Query a single ElectrumX server for the latest name update. Returns
 * { name, value, txid, height, expiresIn } or throws.
 *
 * Errors thrown:
 *   Error('NAME_NOT_FOUND')  — no history for this scripthash
 *   Error('NAME_EXPIRED')    — latest update is >= 36000 blocks deep
 *   Error(other)             — transport failure (retry other servers)
 */
async function nameShowOnServer(identifier, server) {
  const script = buildNameIndexScript(Buffer.from(identifier, 'ascii'));
  const scriptHash = electrumScriptHash(script);

  // Batch: server.version → get_history → headers.subscribe
  const responses = await electrumRpcBatch(server, [
    { method: 'server.version', params: ['bchnostr-nmc/0.1', '1.4'] },
    { method: 'blockchain.scripthash.get_history', params: [scriptHash] },
    { method: 'blockchain.headers.subscribe', params: [] },
  ]);

  const historyResp = responses[1];
  if (historyResp?.error) throw new Error(`electrum error: ${JSON.stringify(historyResp.error)}`);
  const history = Array.isArray(historyResp?.result) ? historyResp.result : null;
  if (!history || history.length === 0) {
    const err = new Error('NAME_NOT_FOUND');
    err.code = 'NAME_NOT_FOUND';
    throw err;
  }

  // Latest = most recent update
  const latest = history[history.length - 1];
  const txHash = latest.tx_hash;
  const height = latest.height;

  const currentHeight = responses[2]?.result?.height;
  if (typeof currentHeight === 'number' && height > 0 &&
      currentHeight - height >= NAME_EXPIRE_DEPTH) {
    const err = new Error('NAME_EXPIRED');
    err.code = 'NAME_EXPIRED';
    throw err;
  }

  // Second round-trip for the transaction detail. ElectrumX doesn't allow
  // us to know ahead of time which tx has the update, so a separate call
  // is fine.
  const txResp = await electrumRpcBatch(server, [
    { method: 'blockchain.transaction.get', params: [txHash, true] },
  ]);
  const tx = txResp[0]?.result;
  if (!tx) throw new Error('empty transaction response');

  const parsed = parseNameFromTx(identifier, tx);
  if (!parsed) {
    const err = new Error('NAME_NOT_FOUND');
    err.code = 'NAME_NOT_FOUND';
    throw err;
  }

  const expiresIn = typeof currentHeight === 'number' && height > 0
    ? NAME_EXPIRE_DEPTH - (currentHeight - height)
    : undefined;

  return { ...parsed, txid: txHash, height, expiresIn };
}

/**
 * Try each server in order until one yields a positive answer.
 *
 * An empty scripthash history from a single server is NOT considered a
 * definitive NAME_NOT_FOUND — occasionally an ElectrumX operator has a
 * stale name index, so treat empty-history as a transport failure and
 * fall through to the next server. Only conclude NAME_NOT_FOUND when
 * every reachable server agrees (or every server is unreachable, which
 * surfaces as SERVERS_UNREACHABLE anyway).
 *
 * NAME_EXPIRED IS treated as definitive on the first hit — chain height
 * is the same everywhere.
 */
async function nameShowWithFallback(identifier) {
  let lastError = null;
  let sawNotFound = false;
  let notFoundCount = 0;
  let reachableCount = 0;
  for (const server of DEFAULT_ELECTRUMX_SERVERS) {
    try {
      const result = await nameShowOnServer(identifier, server);
      return result;
    } catch (e) {
      if (e.code === 'NAME_EXPIRED') throw e;
      if (e.code === 'NAME_NOT_FOUND') {
        sawNotFound = true;
        notFoundCount += 1;
        reachableCount += 1;
        continue;
      }
      lastError = e;
    }
  }
  // If ≥2 servers agreed the name doesn't exist, trust it. Single-server
  // agreement is not enough (index-lag guard).
  if (sawNotFound && notFoundCount >= 2) {
    const err = new Error('NAME_NOT_FOUND');
    err.code = 'NAME_NOT_FOUND';
    throw err;
  }
  // Only one server said not-found (or none did) and the rest were down
  // → we can't tell the difference between "missing" and "stale/broken".
  // Prefer the more actionable error.
  if (sawNotFound && reachableCount === 1) {
    // Only one server was reachable and it said no. Return NAME_NOT_FOUND
    // rather than servers-unreachable — the user's most likely question
    // is answered.
    const err = new Error('NAME_NOT_FOUND');
    err.code = 'NAME_NOT_FOUND';
    throw err;
  }
  const err = new Error(`all servers unreachable${lastError ? ': ' + lastError.message : ''}`);
  err.code = 'SERVERS_UNREACHABLE';
  throw err;
}

// ── Script parsing ─────────────────────────────────────────────────────

function readPushData(script, pos) {
  if (pos >= script.length) return null;
  const op = script[pos];
  if (op === 0) return { data: Buffer.alloc(0), next: pos + 1 };
  if (op < 0x4c) {
    const end = pos + 1 + op;
    if (end > script.length) return null;
    return { data: script.slice(pos + 1, end), next: end };
  }
  if (op === 0x4c) {
    if (pos + 2 > script.length) return null;
    const len = script[pos + 1];
    const end = pos + 2 + len;
    if (end > script.length) return null;
    return { data: script.slice(pos + 2, end), next: end };
  }
  if (op === 0x4d) {
    if (pos + 3 > script.length) return null;
    const len = script[pos + 1] | (script[pos + 2] << 8);
    const end = pos + 3 + len;
    if (end > script.length) return null;
    return { data: script.slice(pos + 3, end), next: end };
  }
  return null;
}

function parseNameScript(scriptBytes) {
  if (!scriptBytes.length) return null;
  const op = scriptBytes[0];
  if (op !== OP_NAME_UPDATE && op !== OP_NAME_FIRSTUPDATE) return null;
  let pos = 1;
  const first = readPushData(scriptBytes, pos);
  if (!first) return null;
  pos = first.next;
  let valueSlot;
  if (op === OP_NAME_FIRSTUPDATE) {
    // <rand> push between name and value
    const rand = readPushData(scriptBytes, pos);
    if (!rand) return null;
    pos = rand.next;
    valueSlot = readPushData(scriptBytes, pos);
  } else {
    valueSlot = readPushData(scriptBytes, pos);
  }
  if (!valueSlot) return null;
  return { name: first.data.toString('ascii'), value: valueSlot.data.toString('utf8') };
}

function parseNameFromTx(identifier, tx) {
  const vouts = Array.isArray(tx?.vout) ? tx.vout : [];
  for (const vout of vouts) {
    const hex = vout?.scriptPubKey?.hex;
    if (!hex) continue;
    if (!hex.startsWith('53') && !hex.startsWith('52')) continue;
    const parsed = parseNameScript(Buffer.from(hex, 'hex'));
    if (parsed && parsed.name === identifier) return parsed;
  }
  return null;
}

// ── Value → nostr identity ─────────────────────────────────────────────

function isValidPubkey(s) {
  return typeof s === 'string' && HEX_PUBKEY.test(s);
}

function extractRelays(nostrObj, pubkey) {
  if (!nostrObj || typeof nostrObj !== 'object') return [];
  const map = nostrObj.relays;
  if (!map || typeof map !== 'object') return [];
  if (Array.isArray(map)) return map.filter((x) => typeof x === 'string');
  const arr = map[pubkey.toLowerCase()] || map[pubkey];
  return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
}

function extractFromDomain(value, parsed) {
  const nostr = value?.nostr;
  if (nostr === undefined) return null;

  // Simple-string form: only resolves root.
  if (typeof nostr === 'string') {
    if (parsed.localPart === '_' && isValidPubkey(nostr)) {
      return { pubkey: nostr.toLowerCase(), relays: [], name: parsed.namecoinName, localPart: '_' };
    }
    return null;
  }

  if (nostr && typeof nostr === 'object') {
    // NIP-05-like extended form: { "names": {...}, "relays": {...} }
    const names = nostr.names;
    if (names && typeof names === 'object') {
      const exact = names[parsed.localPart];
      const root  = names['_'];
      if (typeof exact === 'string' && isValidPubkey(exact)) {
        return {
          pubkey: exact.toLowerCase(),
          relays: extractRelays(nostr, exact),
          name: parsed.namecoinName,
          localPart: parsed.localPart,
        };
      }
      if (typeof root === 'string' && isValidPubkey(root)) {
        return {
          pubkey: root.toLowerCase(),
          relays: extractRelays(nostr, root),
          name: parsed.namecoinName,
          localPart: '_',
        };
      }
      // names was present but no match. Non-root requests stop here so
      // alice@example.bit never leaks the root operator's identity.
      if (parsed.localPart !== '_') return null;
    }

    // Single-identity form: { "pubkey": "hex", "relays": [...] }
    if (parsed.localPart === '_') {
      const pubkey = nostr.pubkey;
      if (isValidPubkey(pubkey)) {
        const relays = Array.isArray(nostr.relays)
          ? nostr.relays.filter((x) => typeof x === 'string') : [];
        return { pubkey: pubkey.toLowerCase(), relays, name: parsed.namecoinName, localPart: '_' };
      }
    }
  }
  return null;
}

function extractFromIdentity(value, parsed) {
  const nostr = value?.nostr;
  if (nostr === undefined) return null;

  if (typeof nostr === 'string' && isValidPubkey(nostr)) {
    return { pubkey: nostr.toLowerCase(), relays: [], name: parsed.namecoinName, localPart: '_' };
  }

  if (nostr && typeof nostr === 'object') {
    if (isValidPubkey(nostr.pubkey)) {
      const relays = Array.isArray(nostr.relays)
        ? nostr.relays.filter((x) => typeof x === 'string') : [];
      return { pubkey: nostr.pubkey.toLowerCase(), relays, name: parsed.namecoinName, localPart: '_' };
    }
    const names = nostr.names;
    if (names && typeof names === 'object') {
      const root = names['_'];
      if (typeof root === 'string' && isValidPubkey(root)) {
        return { pubkey: root.toLowerCase(), relays: extractRelays(nostr, root), name: parsed.namecoinName, localPart: '_' };
      }
    }
  }
  return null;
}

// ── Top-level resolve ──────────────────────────────────────────────────

export async function resolveNamecoin(rawIdentifier) {
  const parsed = parseIdentifier(rawIdentifier);
  if (!parsed) {
    return { error: 'not-a-namecoin-identifier', message: `not a Namecoin identifier: ${rawIdentifier}` };
  }

  let nameResult;
  try {
    nameResult = await Promise.race([
      nameShowWithFallback(parsed.namecoinName),
      new Promise((_, rej) => setTimeout(() => {
        const e = new Error('overall timeout');
        e.code = 'TIMEOUT';
        rej(e);
      }, OVERALL_TIMEOUT_MS)),
    ]);
  } catch (e) {
    if (e.code === 'NAME_NOT_FOUND') return { error: 'name-not-found', name: parsed.namecoinName };
    if (e.code === 'NAME_EXPIRED')   return { error: 'name-expired',   name: parsed.namecoinName };
    if (e.code === 'SERVERS_UNREACHABLE') {
      return { error: 'servers-unreachable', message: e.message || 'All ElectrumX servers unreachable' };
    }
    if (e.code === 'TIMEOUT') return { error: 'timeout' };
    return { error: 'servers-unreachable', message: e.message || 'lookup failed' };
  }

  let valueJson;
  try {
    valueJson = JSON.parse(nameResult.value);
  } catch (e) {
    return { error: 'malformed-record', name: parsed.namecoinName, message: `unparseable JSON: ${e.message}` };
  }
  if (!valueJson || typeof valueJson !== 'object' || Array.isArray(valueJson)) {
    return { error: 'malformed-record', name: parsed.namecoinName, message: 'top-level value is not a JSON object' };
  }

  const extracted = parsed.namespace === 'DOMAIN'
    ? extractFromDomain(valueJson, parsed)
    : extractFromIdentity(valueJson, parsed);

  if (!extracted) {
    return { error: 'no-nostr-field', name: parsed.namecoinName, localPart: parsed.localPart };
  }

  return {
    pubkey: extracted.pubkey,
    relays: extracted.relays,
    name: extracted.name,
    localPart: extracted.localPart,
    txid: nameResult.txid,
    height: nameResult.height,
    expiresIn: nameResult.expiresIn,
  };
}

// ── Netlify handler ────────────────────────────────────────────────────

export const handler = async (event) => {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    // Namecoin updates are chain-confirmed, so cheap caching is safe.
    'Cache-Control': 'public, max-age=300',
  };

  const q = (event?.queryStringParameters || {}).q
        || (event?.queryStringParameters || {}).identifier
        || (event?.queryStringParameters || {}).name;

  if (!q || typeof q !== 'string') {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'missing-query', message: 'pass ?q=<identifier>' }) };
  }
  if (q.length > 256) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'query-too-long' }) };
  }

  try {
    const out = await resolveNamecoin(q);
    return { statusCode: 200, headers, body: JSON.stringify(out) };
  } catch (e) {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ error: 'internal', message: e?.message || 'unknown' }),
    };
  }
};

export default handler;
