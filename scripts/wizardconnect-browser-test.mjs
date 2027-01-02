// Automated browser test for WizardConnect NIP-06 login and publishing.
//
// Dependency-free harness: starts a loopback NIP-01 relay over TLS
// (wss://lvh.me:<port>), starts Vite for the app and local signer page, and
// drives Chromium over CDP. No Playwright package is required.
//
// Run: npm run test:wizardconnect

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_MESSAGE = 'Hello World from NIP-06 on BCHNostr using WizardConnect';
const TEST_BCH_ADDRESS = 'qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a';
const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const TEST_NIP06_PATH = "m/44'/1237'/0'/0/0";

function deriveTestWallet(nip06Path = TEST_NIP06_PATH) {
  const seed = mnemonicToSeedSync(TEST_MNEMONIC, '');
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(nip06Path);
  if (!child.privateKey) throw new Error('NIP-06 derivation failed');
  return { secretKey: child.privateKey, pubkey: getPublicKey(child.privateKey) };
}

const TEST_WALLET = deriveTestWallet();
const TEST_WALLET_ACCOUNT_1 = deriveTestWallet("m/44'/1237'/1'/0/0");

function log(...args) {
  console.log('[wizardconnect-e2e]', ...args);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(condition, label, timeoutMs = 30000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await condition();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  const reason = lastError instanceof Error ? ` Last error: ${lastError.message}` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}.${reason}`);
}

function generateCert(dir) {
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-days', '1',
    '-subj', '/CN=lvh.me',
    '-addext', 'subjectAltName=DNS:lvh.me',
  ], { stdio: 'ignore' });
  return { keyPath, certPath };
}

function matchesFilter(event, filter) {
  if (Array.isArray(filter.ids) && !filter.ids.includes(event.id)) return false;
  if (Array.isArray(filter.authors) && !filter.authors.includes(event.pubkey)) return false;
  if (Array.isArray(filter.kinds) && !filter.kinds.includes(event.kind)) return false;
  for (const key of Object.keys(filter)) {
    if (!key.startsWith('#') || key.length !== 2) continue;
    const name = key[1];
    const values = filter[key];
    if (!Array.isArray(values)) continue;
    if (!event.tags.some((tag) => tag[0] === name && values.includes(tag[1]))) return false;
  }
  if (typeof filter.since === 'number' && event.created_at < filter.since) return false;
  if (typeof filter.until === 'number' && event.created_at > filter.until) return false;
  return true;
}

async function startRelay() {
  const tlsDir = mkdtempSync(path.join(os.tmpdir(), 'bchnostr-wiz-tls-'));
  const { keyPath, certPath } = generateCert(tlsDir);
  const port = await freePort();
  const url = `wss://lvh.me:${port}`;
  const normalizedRelayUrl = new URL(url).toString();
  const relaySecret = generateSecretKey();
  const relayPubkey = getPublicKey(relaySecret);
  const relayInfo = {
    name: 'BCHNostr Loopback Relay',
    description: 'Local loopback relay for the WizardConnect browser test',
    self: relayPubkey,
    supported_nips: [1, 9, 11, 29, 42],
    limitation: {
      max_message_length: 262144,
      max_subscriptions: 100,
      max_filters: 20,
      max_limit: 1000,
      max_event_tags: 300,
      max_content_length: 65536,
    },
  };
  const server = createHttpsServer({
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
  }, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
    res.setHeader('Content-Type', 'application/nostr+json');
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    res.statusCode = 200;
    res.end(JSON.stringify(relayInfo));
  });
  const wss = new WebSocketServer({ server });
  const events = [];
  const ids = new Set();
  const authEvents = [];
  const addEvent = (event) => {
    if (ids.has(event.id)) return;
    ids.add(event.id);
    events.push(event);
  };

  // Seed events for the batch 3 browser checks: NIP-48 bridged note,
  // NIP-5A named site manifest, NIP-66 liveness reports, and NIP-29 group
  // metadata/admin records signed by the relay key.
  const now = Math.floor(Date.now() / 1000);
  const bridgedAuthorSecret = generateSecretKey();
  addEvent(finalizeEvent({
    kind: 1,
    created_at: now,
    tags: [
      ['proxy', 'https://activitypub.example/users/alice/status/1', 'activitypub'],
      ['t', 'bchnostr'],
      ['client', 'BCHNostr'],
    ],
    content: 'Bridged note for browser test',
  }, bridgedAuthorSecret));
  addEvent(finalizeEvent({
    kind: 35128,
    created_at: now,
    tags: [
      ['d', 'browser-site'],
      ['path', '/index.html', '186ea5fd14e88fd1ac49351759e7ab906fa94892002b60bf7f5a428f28ca1c99'],
      ['title', 'Browser Nsite'],
      ['description', 'Nsite manifest for the local signer browser test'],
      ['server', 'https://blossom.primal.net'],
    ],
    content: '',
  }, TEST_WALLET.secretKey));
  const monitorSecrets = [generateSecretKey(), generateSecretKey()];
  for (let i = 0; i < monitorSecrets.length; i += 1) {
    const secret = monitorSecrets[i];
    addEvent(finalizeEvent({
      kind: 10166,
      created_at: now,
      tags: [['frequency', '3600'], ['c', 'open']],
      content: '',
    }, secret));
    addEvent(finalizeEvent({
      kind: 30166,
      created_at: now,
      tags: [
        ['d', normalizedRelayUrl],
        ['n', 'clearnet'],
        ['T', 'General'],
        ['N', '1'],
        ['rtt-open', String(100 + i * 100)],
        ['rtt-read', '80'],
      ],
      content: '',
    }, secret));
  }
  addEvent(finalizeEvent({
    kind: 39000,
    created_at: now,
    tags: [['d', 'pizza'], ['name', 'Pizza Club'], ['about', 'Loopback NIP-29 test group']],
    content: '',
  }, relaySecret));
  addEvent(finalizeEvent({
    kind: 39001,
    created_at: now,
    tags: [['d', 'pizza'], ['p', TEST_WALLET.pubkey, 'admin']],
    content: '',
  }, relaySecret));

  const send = (ws, message) => {
    if (ws.readyState === 1) {
      try { ws.send(JSON.stringify(message)); } catch { /* closed */ }
    }
  };

  wss.on('connection', (ws) => {
    const subs = new Map();
    ws.__subs = subs;
    ws.on('message', (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (!Array.isArray(message)) return;
      const [type] = message;
      if (type === 'AUTH') {
        const event = message[1];
        if (!event || event.kind !== 22242 || !verifyEvent(event)) {
          send(ws, ['OK', event?.id || '', false, 'invalid: bad auth event']);
          return;
        }
        const challenge = event.tags.find((tag) => tag[0] === 'challenge')?.[1];
        const relayTag = event.tags.find((tag) => tag[0] === 'relay')?.[1];
        const relayMatches = typeof relayTag === 'string'
          && relayTag.replace(/\/$/, '') === url.replace(/\/$/, '');
        if (challenge && challenge === ws.__challenge && relayMatches) {
          ws.__authed = true;
          authEvents.push(event);
          send(ws, ['OK', event.id, true, '']);
        } else {
          send(ws, ['OK', event.id, false, 'invalid: challenge or relay mismatch']);
        }
        return;
      }
      if (type === 'EVENT') {
        const event = message[1];
        if (!event || typeof event.id !== 'string' || !verifyEvent(event)) {
          send(ws, ['OK', event?.id || '', false, 'invalid: bad event']);
          return;
        }
        if (!ids.has(event.id)) {
          ids.add(event.id);
          events.push(event);
          for (const client of wss.clients) {
            for (const sub of client.__subs?.values() || []) {
              if (sub.filters.some((filter) => matchesFilter(event, filter))) {
                send(client, ['EVENT', sub.id, event]);
              }
            }
          }
        }
        send(ws, ['OK', event.id, true, '']);
        return;
      }
      if (type === 'REQ') {
        const subId = String(message[1]);
        if (subId.startsWith('rg') && !ws.__challengeSent) {
          ws.__challengeSent = true;
          ws.__challenge = `challenge-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          send(ws, ['AUTH', ws.__challenge]);
        }
        const filters = message.slice(2).filter((f) => f && typeof f === 'object' && !Array.isArray(f));
        subs.set(subId, { id: subId, filters });
        const seen = new Set();
        for (const filter of filters) {
          let matched = events.filter((event) => matchesFilter(event, filter));
          matched.sort((a, b) => b.created_at - a.created_at);
          if (typeof filter.limit === 'number') matched = matched.slice(0, filter.limit);
          for (const event of matched) {
            if (seen.has(event.id)) continue;
            seen.add(event.id);
            send(ws, ['EVENT', subId, event]);
          }
        }
        send(ws, ['EOSE', subId]);
        return;
      }
      if (type === 'CLOSE') {
        subs.delete(String(message[1]));
      }
    });
    ws.on('close', () => { ws.__subs = undefined; });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    url,
    relayPubkey,
    normalizedRelayUrl,
    events,
    authEvents,
    async close() {
      for (const client of wss.clients) {
        try { client.terminate(); } catch { /* ignore */ }
      }
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
      rmSync(tlsDir, { recursive: true, force: true });
    },
  };
}

async function startVite(relayUrl) {
  const port = await freePort();
  const viteBin = path.join(ROOT, 'node_modules', '.bin', 'vite');
  const output = [];
  const child = spawn(viteBin, ['--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: ROOT,
    env: {
      ...process.env,
      VITE_WIZARDCONNECT_RELAY_URLS: relayUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const capture = (chunk) => {
    output.push(String(chunk));
    if (output.length > 200) output.shift();
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  child.on('exit', (code) => {
    if (code !== null && code !== 0) output.push(`vite exited with code ${code}`);
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    if (child.exitCode !== null) {
      throw new Error(`vite exited early: ${output.join('').slice(-2000)}`);
    }
    const response = await fetch(baseUrl);
    return response.ok;
  }, 'Vite dev server', 60000, 200);
  log(`vite ready at ${baseUrl} (relay ${relayUrl})`);
  return {
    baseUrl,
    output,
    async close() {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        sleep(2000).then(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }),
      ]);
    },
  };
}

function findChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (existsSync(cache)) {
    const entries = readdirSync(cache).sort().reverse();
    for (const entry of entries) {
      if (!entry.startsWith('chromium')) continue;
      candidates.push(path.join(cache, entry, 'chrome-linux64', 'chrome'));
      candidates.push(path.join(cache, entry, 'chrome-linux', 'chrome'));
      candidates.push(path.join(cache, entry, 'chrome-linux', 'headless_shell'));
      candidates.push(path.join(cache, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
    }
  }
  candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
  return candidates.find((candidate) => existsSync(candidate));
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (typeof message.id === 'number') {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
        else pending.resolve(message.result ?? {});
        return;
      }
      if (message.method) {
        for (const listener of this.listeners.get(message.method) || []) {
          listener(message.params || {}, message.sessionId);
        }
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP websocket failed')), { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, listener) {
    const list = this.listeners.get(method) || [];
    list.push(listener);
    this.listeners.set(method, list);
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function launchChrome() {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('Chromium not found. Set CHROME_PATH.');
  const profileDir = mkdtempSync(path.join(os.tmpdir(), 'bchnostr-wiz-chrome-'));
  const port = await freePort();
  const stderr = [];
  const child = spawn(chromePath, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--ignore-certificate-errors',
    '--disable-background-networking',
    '--disable-component-update',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    '--host-resolver-rules=MAP lvh.me 127.0.0.1',
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (chunk) => {
    stderr.push(String(chunk));
    if (stderr.length > 100) stderr.shift();
  });

  const version = await waitFor(async () => {
    if (child.exitCode !== null) {
      throw new Error(`chrome exited early: ${stderr.join('').slice(-2000)}`);
    }
    const response = await fetch(`http://127.0.0.1:${port}/json/version`);
    if (!response.ok) return null;
    return response.json();
  }, 'Chromium DevTools endpoint', 30000, 150);
  log(`Chromium ready (${chromePath})`);
  return {
    version,
    async close() {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        sleep(2000).then(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }),
      ]);
      rmSync(profileDir, { recursive: true, force: true });
    },
  };
}

async function openPage(cdp, logs, name, browserContextId) {
  const targetParams = { url: 'about:blank' };
  if (browserContextId) targetParams.browserContextId = browserContextId;
  const { targetId } = await cdp.send('Target.createTarget', targetParams);
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.setBypassCSP', { enabled: true }, sessionId);

  cdp.on('Runtime.consoleAPICalled', (params, eventSession) => {
    if (eventSession !== sessionId) return;
    const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
    if (text) logs.push(`[${name}:console] ${text}`);
  });
  cdp.on('Runtime.exceptionThrown', (params, eventSession) => {
    if (eventSession !== sessionId) return;
    const details = params.exceptionDetails || {};
    logs.push(`[${name}:exception] ${details.exception?.description || details.text || 'exception'}`);
  });

  const page = {
    sessionId,
    logs,
    async evaluate(expression, awaitPromise = true) {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise,
        returnByValue: true,
      }, sessionId);
      if (result.exceptionDetails) {
        const details = result.exceptionDetails;
        throw new Error(details.exception?.description || details.text || 'evaluation failed');
      }
      return result.result?.value;
    },
    async navigate(url) {
      await cdp.send('Page.navigate', { url }, sessionId);
      await sleep(350);
      await waitFor(
        () => page.evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`),
        `${name} page load (${url})`,
        60000,
        150,
      );
    },
  };
  return page;
}

const clickButtonExpression = (text) => `(() => {
  const normalize = (value) => (value || '').replace(/\\s+/g, ' ').trim();
  const visible = [...document.querySelectorAll('button')].filter((button) => {
    if (normalize(button.textContent) !== ${JSON.stringify(text)}) return false;
    const rect = button.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  const button = visible[0];
  if (!button) {
    const all = [...document.querySelectorAll('button')]
      .map((item) => normalize(item.textContent))
      .filter(Boolean)
      .join(' | ');
    throw new Error('Button not found: ${text}. Available: ' + all);
  }
  if (button.disabled) throw new Error('Button is disabled: ${text}');
  button.click();
  return true;
})()`;

const setTextareaExpression = (selector, value) => `(() => {
  const element = document.querySelector(${JSON.stringify(selector)});
  if (!element) throw new Error('Textarea not found: ' + ${JSON.stringify(selector)});
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(element, ${JSON.stringify(value)});
  element.dispatchEvent(new Event('input', { bubbles: true }));
  return element.value;
})()`;

const setSelectorValueExpression = (selector, value) => `(() => {
  const element = document.querySelector(${JSON.stringify(selector)});
  if (!element) throw new Error('Field not found: ' + ${JSON.stringify(selector)});
  const proto = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(element, ${JSON.stringify(value)});
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  return element.value;
})()`;

const setFieldByPlaceholderExpression = (placeholder, value) => `(() => {
  const element = [...document.querySelectorAll('input, textarea')]
    .find((item) => item.placeholder === ${JSON.stringify(placeholder)});
  if (!element) {
    const found = [...document.querySelectorAll('input, textarea')].map((item) => item.placeholder).filter(Boolean);
    throw new Error('Field not found by placeholder: ${placeholder}. Found: ' + found.join(' | '));
  }
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(element, ${JSON.stringify(value)});
  element.dispatchEvent(new Event('input', { bubbles: true }));
  return element.value;
})()`;

const clickSelectorExpression = (selector) => `(() => {
  const element = document.querySelector(${JSON.stringify(selector)});
  if (!element) throw new Error('Element not found: ' + ${JSON.stringify(selector)});
  if (element.disabled) throw new Error('Element is disabled: ' + ${JSON.stringify(selector)});
  element.click();
  return true;
})()`;

const checkLabelCheckboxExpression = (text) => `(() => {
  const label = [...document.querySelectorAll('label')]
    .find((item) => (item.textContent || '').includes(${JSON.stringify(text)}));
  if (!label) throw new Error('Label not found: ' + ${JSON.stringify(text)});
  const input = label.querySelector('input[type="checkbox"]');
  if (!input) throw new Error('Checkbox not found in label: ' + ${JSON.stringify(text)});
  if (!input.checked) input.click();
  return input.checked;
})()`;

let currentAppLogs = [];

async function gotoLoggedIn(app, url, label) {
  const walletReadyCount = () => currentAppLogs
    .filter((line) => line.includes('Received message wallet_ready from relay')).length;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const readyBefore = walletReadyCount();
    await app.navigate(url);
    await waitFor(
      () => app.evaluate(`(() => {
        const loggedIn = ![...document.querySelectorAll('button')]
          .some((button) => (button.textContent || '').trim() === 'Log In');
        return document.readyState === 'complete' && loggedIn;
      })()`),
      `${label} (logged-in shell)`,
      30000,
      150,
    );
    // A full page load restores the saved WizardConnect pairing; wait until
    // the local signer page answers wallet_ready before interacting.
    try {
      await waitFor(
        () => walletReadyCount() > readyBefore,
        `${label} WizardConnect reconnect`,
        8000,
        150,
      );
      await sleep(200);
      return;
    } catch {
      if (attempt === 2) break;
    }
  }
  throw new Error(`${label}: WizardConnect did not reconnect after reload`);
}

async function waitForBodyText(app, text, label, timeoutMs = 30000) {
  await waitFor(
    () => app.evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`),
    label,
    timeoutMs,
    150,
  );
}

async function waitForRelayEvent(relay, predicate, label, timeoutMs = 30000) {
  return waitFor(
    () => relay.events.find((event) => {
      try { return predicate(event); } catch { return false; }
    }),
    label,
    timeoutMs,
    120,
  );
}

const hasTag = (event, name, value) => event.tags.some((tag) => tag[0] === name && (value === undefined || tag[1] === value));

const pairingUriExpression = `(() => {
  const code = [...document.querySelectorAll('code')]
    .map((node) => (node.textContent || '').trim())
    .find((text) => text.startsWith('wiz://'));
  return code || null;
})()`;

async function runIsolatedWalletScenario(cdp, vite, relay, options) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const appLogs = [];
  const walletLogs = [];
  try {
    const app = await openPage(cdp, appLogs, `${options.name}-app`, browserContextId);
    const wallet = await openPage(cdp, walletLogs, `${options.name}-wallet`, browserContextId);
    await app.navigate(vite.baseUrl + '/');
    await app.evaluate(`(() => {
      localStorage.clear();
      localStorage.setItem('nostr:app-config', JSON.stringify({
        relayMetadata: { relays: [{ url: ${JSON.stringify(relay.url)}, read: true, write: true }] },
      }));
      location.reload();
      return true;
    })()`);
    await waitFor(
      () => app.evaluate('document.readyState === "complete" && !!document.querySelector("button")'),
      `${options.name} app reload`,
      60000,
      200,
    );
    await app.evaluate(clickButtonExpression('Log In'));
    await waitFor(
      () => app.evaluate(`document.body.innerText.includes('Connect BCH Wallet')`),
      `${options.name} WizardConnect panel`,
      15000,
    );
    await app.evaluate(clickButtonExpression('Connect BCH Wallet'));
    const pairingUri = await waitFor(
      () => app.evaluate(pairingUriExpression),
      `${options.name} pairing URI`,
      15000,
    );
    await wallet.navigate(`${vite.baseUrl}/test-wallet/index.html${options.query}`);
    const identity = await waitFor(
      () => wallet.evaluate(`window.__nip06Wallet ? {
        pubkey: window.__nip06Wallet.pubkey,
        mode: window.__nip06Wallet.mode,
        path: window.__nip06Wallet.path,
        accountIndex: window.__nip06Wallet.accountIndex,
      } : null`),
      `${options.name} wallet page`,
      30000,
    );
    if (identity.mode !== options.mode) {
      throw new Error(`${options.name}: wallet mode ${identity.mode} != ${options.mode}`);
    }
    if (options.accountIndex !== undefined && identity.accountIndex !== options.accountIndex) {
      throw new Error(`${options.name}: account ${identity.accountIndex} != ${options.accountIndex}`);
    }
    if (options.expectedPubkey && identity.pubkey !== options.expectedPubkey) {
      throw new Error(`${options.name}: pubkey ${identity.pubkey} != ${options.expectedPubkey}`);
    }
    await wallet.evaluate(setTextareaExpression('#uri', pairingUri));
    await wallet.evaluate(`document.getElementById('connect').click(); true`);
    await waitFor(
      () => wallet.evaluate(`!!(window.__nip06Wallet && window.__nip06Wallet.connected() && window.__nip06Wallet.readySent())`),
      `${options.name} wallet_ready handshake`,
      20000,
    );
    await waitFor(
      () => app.evaluate(`(() => {
        return localStorage.getItem('bchnostr:current-user') === ${JSON.stringify(identity.pubkey)}
          && localStorage.getItem('bchnostr:login-method') === 'wizardconnect'
          && !!localStorage.getItem('bchnostr:wizardconnect-nip06');
      })()`),
      `${options.name} login persistence`,
      20000,
    );
    const stored = await app.evaluate(`JSON.parse(localStorage.getItem('bchnostr:wizardconnect-nip06') || 'null')`);
    if (
      !stored
      || stored.pubkey !== identity.pubkey
      || stored.identitySource !== options.mode
      || stored.identityPath !== options.expectedPath
    ) {
      throw new Error(`${options.name}: unexpected stored session ${JSON.stringify(stored)}`);
    }
    if (Object.prototype.hasOwnProperty.call(stored, 'paths') || JSON.stringify(stored).includes('xpub')) {
      throw new Error(`${options.name}: session storage contains xpub data`);
    }
    const composerTextarea = "textarea[placeholder=\"What's happening in BCH?\"]";
    await waitFor(
      () => app.evaluate(`!!document.querySelector(${JSON.stringify(composerTextarea)})`),
      `${options.name} composer`,
      30000,
      200,
    );
    await sleep(500);
    await app.evaluate(setTextareaExpression(composerTextarea, options.message));
    await waitFor(
      () => app.evaluate(`(() => {
        const normalize = (value) => (value || '').replace(/\\s+/g, ' ').trim();
        const button = [...document.querySelectorAll('button')].find((item) =>
          normalize(item.textContent) === 'Post' && !item.disabled
        );
        return !!button;
      })()`),
      `${options.name} enabled Post button`,
      10000,
    );
    await app.evaluate(clickButtonExpression('Post'));
    const published = await waitForRelayEvent(relay, (event) =>
      event.kind === 1
      && event.pubkey === identity.pubkey
      && event.content === options.message, `${options.name} published note`);
    log(`${options.name} login and signing verified as ${identity.pubkey.slice(0, 16)}…`);

    if (options.editMessage) {
      await waitForBodyText(app, options.message, `${options.name} published note rendered`);
      await app.evaluate(`(() => {
        const card = [...document.querySelectorAll('article')]
          .find((article) => (article.innerText || '').includes(${JSON.stringify(options.message)}));
        if (!card) throw new Error('published note card not found');
        const menu = [...card.querySelectorAll('button')]
          .find((button) => button.querySelector('svg.lucide-ellipsis'));
        if (!menu) throw new Error('note menu button not found');
        menu.click();
        return true;
      })()`);
      await app.evaluate(clickButtonExpression('Edit post'));
      await waitFor(
        () => app.evaluate(`!![...document.querySelectorAll('article textarea')]
          .find((element) => (element.value || '').includes(${JSON.stringify(options.message)}))`),
        `${options.name} edit textarea`,
        10000,
      );
      await app.evaluate(`(() => {
        const textarea = [...document.querySelectorAll('article textarea')]
          .find((element) => (element.value || '').includes(${JSON.stringify(options.message)}));
        if (!textarea) throw new Error('edit textarea not found');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(textarea, ${JSON.stringify(options.editMessage)});
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        return textarea.value;
      })()`);
      await app.evaluate(clickButtonExpression('Save'));
      const editEvent = await waitForRelayEvent(relay, (event) =>
        event.kind === 1010
        && event.pubkey === identity.pubkey
        && event.content === options.editMessage
        && event.tags.some((tag) => tag[0] === 'e' && tag[1] === published.id), `${options.name} NIP-41 kind 1010 edit`);
      if (relay.events.some((event) =>
        event.kind === 1 && event.pubkey === identity.pubkey && event.content === options.editMessage)) {
        throw new Error(`${options.name}: edit published a duplicate kind 1 note`);
      }
      await waitForBodyText(app, options.editMessage, `${options.name} edited note rendered`);
      log(`${options.name} edit verified with kind 1010 event ${editEvent.id.slice(0, 16)}…`);

      // Edited marker opens revision history with original + revision content.
      await app.evaluate(`(() => {
        const button = [...document.querySelectorAll('button')]
          .find((item) => /^\\(edited/.test((item.textContent || '').trim()));
        if (!button) throw new Error('edited marker button not found');
        button.click();
        return true;
      })()`);
      await waitForBodyText(app, 'Edit history', `${options.name} edit history panel`);
      await waitFor(
        () => app.evaluate(`(() => {
          const text = document.body.innerText;
          return text.includes('Edit history')
            && text.includes(${JSON.stringify(options.message)})
            && text.includes(${JSON.stringify(options.editMessage)});
        })()`),
        `${options.name} edit history original and revision`,
        10000,
      );
      log(`${options.name} edit history verified`);

      // Reply edit + delete in the thread ReplyThread UI.
      const replyText = `${options.name} reply from wallet`;
      const editedReplyText = `${options.name} reply edited`;
      const readyBefore = appLogs
        .filter((line) => line.includes('Received message wallet_ready from relay')).length;
      await app.navigate(`${vite.baseUrl}/note/${published.id}`);
      await waitForBodyText(app, options.editMessage, `${options.name} note page`);
      await waitFor(
        () => appLogs.filter((line) => line.includes('Received message wallet_ready from relay')).length > readyBefore,
        `${options.name} note page wallet reconnect`,
        15000,
        150,
      );
      await waitFor(
        () => app.evaluate(`!![...document.querySelectorAll('textarea')]
          .find((el) => el.placeholder === 'Post your reply…')`),
        `${options.name} note reply composer`,
        15000,
      );
      await app.evaluate(setFieldByPlaceholderExpression('Post your reply…', replyText));
      await app.evaluate(clickButtonExpression('Reply'));
      const replyEvent = await waitForRelayEvent(relay, (event) =>
        event.kind === 1
        && event.pubkey === identity.pubkey
        && event.content === replyText
        && event.tags.some((tag) => tag[0] === 'e' && tag[1] === published.id), `${options.name} reply event`);
      await waitForBodyText(app, replyText, `${options.name} reply rendered`);

      const openReplyMenu = async () => {
        await app.evaluate(`(() => {
          const containers = [...document.querySelectorAll('.group.relative')]
            .filter((el) => (el.innerText || '').includes(${JSON.stringify(replyText)})
              || (el.innerText || '').includes(${JSON.stringify(editedReplyText)}));
          const container = containers[containers.length - 1];
          if (!container) throw new Error('reply container not found');
          const menu = [...container.querySelectorAll('button')]
            .find((button) => button.querySelector('svg.lucide-ellipsis'));
          if (!menu) throw new Error('reply menu button not found');
          menu.click();
          return true;
        })()`);
      };
      await openReplyMenu();
      await app.evaluate(clickButtonExpression('Edit reply'));
      await waitFor(
        () => app.evaluate(`!![...document.querySelectorAll('textarea')]
          .find((el) => (el.value || '').includes(${JSON.stringify(replyText)}))`),
        `${options.name} reply edit textarea`,
        10000,
      );
      await app.evaluate(`(() => {
        const textarea = [...document.querySelectorAll('textarea')]
          .find((el) => (el.value || '').includes(${JSON.stringify(replyText)}));
        if (!textarea) throw new Error('reply edit textarea not found');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(textarea, ${JSON.stringify(editedReplyText)});
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        return textarea.value;
      })()`);
      await app.evaluate(clickButtonExpression('Save'));
      const replyEditEvent = await waitForRelayEvent(relay, (event) =>
        event.kind === 1010
        && event.pubkey === identity.pubkey
        && event.content === editedReplyText
        && event.tags.some((tag) => tag[0] === 'e' && tag[1] === replyEvent.id), `${options.name} reply kind 1010 edit`);
      await waitForBodyText(app, editedReplyText, `${options.name} edited reply rendered`);
      log(`${options.name} reply edit verified with kind 1010 event ${replyEditEvent.id.slice(0, 16)}…`);

      await app.evaluate(`window.confirm = () => true; true`);
      await openReplyMenu();
      await app.evaluate(clickButtonExpression('Delete reply'));
      const replyDeletion = await waitForRelayEvent(relay, (event) =>
        event.kind === 5
        && event.pubkey === identity.pubkey
        && event.tags.some((tag) => tag[0] === 'e' && tag[1] === replyEvent.id), `${options.name} reply deletion event`);
      if (!replyDeletion.tags.some((tag) => tag[0] === 'e' && tag[1] === replyEditEvent.id)
        || !replyDeletion.tags.some((tag) => tag[0] === 'k' && tag[1] === '1010')) {
        throw new Error(`${options.name}: reply deletion did not include the kind 1010 edit chain`);
      }
      await waitFor(
        () => app.evaluate(`!document.body.innerText.includes(${JSON.stringify(editedReplyText)})`),
        `${options.name} deleted reply hidden`,
        10000,
      );
      log(`${options.name} reply delete verified with edit chain cleanup`);
    }
  } finally {
    try {
      await cdp.send('Target.disposeBrowserContext', { browserContextId });
    } catch { /* ignore */ }
  }
}

async function run() {
  const relay = await startRelay();
  let vite;
  let chrome;
  let cdp;
  const appLogs = [];
  currentAppLogs = appLogs;
  const walletLogs = [];
  try {
    vite = await startVite(relay.url);
    chrome = await launchChrome();
    cdp = await CDP.connect(chrome.version.webSocketDebuggerUrl || undefined);
    // launchChrome returns the /json/version payload after creating the child.
    // Re-read it when the websocket URL was not attached to the object.
    if (!chrome.version) {
      throw new Error('missing browser websocket url');
    }
  } catch (error) {
    if (relay) await relay.close();
    if (vite) await vite.close();
    if (chrome) await chrome.close();
    throw error;
  }

  try {
    const app = await openPage(cdp, appLogs, 'app');
    const wallet = await openPage(cdp, walletLogs, 'wallet');

    // Seed the app's relay settings with the loopback relay before React boots.
    await app.navigate(vite.baseUrl + '/');
    await app.evaluate(`(() => {
      localStorage.clear();
      localStorage.setItem('nostr:app-config', JSON.stringify({
        relayMetadata: { relays: [{ url: ${JSON.stringify(relay.url)}, read: true, write: true }] },
      }));
      location.reload();
      return true;
    })()`);
    await waitFor(
      () => app.evaluate('document.readyState === "complete" && !!document.querySelector("button")'),
      'app reload with relay config',
      60000,
      200,
    );
    await waitFor(
      () => app.evaluate(`(() => {
        const config = localStorage.getItem('nostr:app-config') || '';
        return config.includes(${JSON.stringify(relay.url)});
      })()`),
      'relay config persisted',
      10000,
    );

    // Open the login dialog and start WizardConnect pairing.
    await app.evaluate(clickButtonExpression('Log In'));
    await waitFor(
      () => app.evaluate(`document.body.innerText.includes('Connect BCH Wallet')`),
      'WizardConnect login panel',
      15000,
    );
    await app.evaluate(clickButtonExpression('Connect BCH Wallet'));
    const rejectedPairingUri = await waitFor(
      () => app.evaluate(pairingUriExpression),
      'WizardConnect pairing URI',
      15000,
    );
    if (!rejectedPairingUri.includes('lvh.me')) {
      throw new Error(`pairing URI did not use loopback relay: ${rejectedPairingUri}`);
    }

    // A wallet that includes xpub paths with nostr_nip06 must be rejected.
    await wallet.navigate(vite.baseUrl + '/test-wallet/index.html?xpub=1');
    await waitFor(
      () => wallet.evaluate(`window.__nip06Wallet ? window.__nip06Wallet.pubkey : null`),
      'xpub test wallet page',
      30000,
    );
    await wallet.evaluate(setTextareaExpression('#uri', rejectedPairingUri));
    await wallet.evaluate(`document.getElementById('connect').click(); true`);
    await waitFor(
      () => wallet.evaluate(`!!(window.__nip06Wallet && window.__nip06Wallet.connected() && window.__nip06Wallet.readySent())`),
      'xpub wallet_ready handshake',
      20000,
    );
    await waitFor(
      () => app.evaluate(`document.body.innerText.includes('sent xpub paths')`),
      'xpub path rejection message',
      15000,
    );
    const rejectedState = await app.evaluate(`({
      currentUser: localStorage.getItem('bchnostr:current-user'),
      session: localStorage.getItem('bchnostr:wizardconnect-nip06'),
    })`);
    if (rejectedState.currentUser || rejectedState.session) {
      throw new Error('xpub session was not rejected cleanly: ' + JSON.stringify(rejectedState));
    }
    log('wallet_ready with xpub paths rejected');

    await app.evaluate(clickButtonExpression('Try Again'));
    const pairingUri = await waitFor(
      () => app.evaluate(pairingUriExpression),
      'replacement WizardConnect pairing URI',
      15000,
    );
    if (!pairingUri.includes('lvh.me')) {
      throw new Error(`pairing URI did not use loopback relay: ${pairingUri}`);
    }
    log('pairing URI generated by app');

    // Connect the local NIP-06 signer page with the pairing URI.
    await wallet.navigate(vite.baseUrl + '/test-wallet/index.html');
    const walletIdentity = await waitFor(
      () => wallet.evaluate(`window.__nip06Wallet ? {
        pubkey: window.__nip06Wallet.pubkey,
        npub: window.__nip06Wallet.npub,
      } : null`),
      'local NIP-06 wallet page',
      30000,
    );
    if (walletIdentity.pubkey !== TEST_WALLET.pubkey) {
      throw new Error(`local signer identity mismatch: ${walletIdentity.pubkey} != ${TEST_WALLET.pubkey}`);
    }
    await wallet.evaluate(setTextareaExpression('#uri', pairingUri));
    await wallet.evaluate(`document.getElementById('connect').click(); true`);
    await waitFor(
      () => wallet.evaluate(`!!(window.__nip06Wallet && window.__nip06Wallet.connected() && window.__nip06Wallet.readySent())`),
      'wallet wallet_ready handshake',
      20000,
    );
    log(`wallet connected as ${walletIdentity.pubkey.slice(0, 16)}…`);

    // The app persists the login and reloads. Allow the restore path to
    // reconnect the relay and reinstall the remote signer.
    await waitFor(
      () => app.evaluate(`(() => {
        return localStorage.getItem('bchnostr:current-user') === ${JSON.stringify(walletIdentity.pubkey)}
          && localStorage.getItem('bchnostr:login-method') === 'wizardconnect'
          && !!localStorage.getItem('bchnostr:wizardconnect-nip06');
      })()`),
      'app WizardConnect login persistence',
      20000,
    );
    const composerTextarea = "textarea[placeholder=\"What's happening in BCH?\"]";
    await waitFor(
      () => app.evaluate(`(() => {
        const textarea = document.querySelector(${JSON.stringify(composerTextarea)});
        return !!textarea;
      })()`),
      'composer after WizardConnect login',
      30000,
      200,
    );
    await sleep(1000);

    // Compose and publish the exact test message through the wallet signer.
    await app.evaluate(setTextareaExpression(composerTextarea, TEST_MESSAGE));
    await waitFor(
      () => app.evaluate(`(() => {
        const normalize = (value) => (value || '').replace(/\\s+/g, ' ').trim();
        const button = [...document.querySelectorAll('button')].find((item) =>
          normalize(item.textContent) === 'Post' && !item.disabled
        );
        return !!button;
      })()`),
      'enabled Post button',
      10000,
    );
    await app.evaluate(clickButtonExpression('Post'));

    const published = await waitFor(
      () => relay.events.find((event) =>
        event.kind === 1
        && event.pubkey === walletIdentity.pubkey
        && event.content === TEST_MESSAGE
      ),
      'published kind 1 event on relay',
      30000,
      150,
    );
    if (!verifyEvent(published)) throw new Error('published event signature invalid');
    const clientTag = published.tags.find((tag) => tag[0] === 'client');
    log(`published event ${published.id.slice(0, 16)}… kind=${published.kind} client=${clientTag?.[1] || 'none'}`);

    // Read back from the relay: drop local cache and reload the app.
    await app.evaluate(`(() => {
      localStorage.removeItem('bchnostr:local-events');
      location.reload();
      return true;
    })()`);
    await waitFor(
      () => app.evaluate(`document.readyState === "complete" && document.body.innerText.includes(${JSON.stringify(TEST_MESSAGE)})`),
      'published note rendered from relay after reload',
      30000,
      250,
    );
    log('note rendered on the feed after reload from relay');
    await waitForBodyText(app, 'Bridged · ActivityPub', 'NIP-48 bridged badge');
    log('NIP-48 bridged badge rendered');

    // ── NIP-24 profile fields, NIP-38 status and NIP-39 linked accounts ──
    await gotoLoggedIn(app, vite.baseUrl + '/settings?tab=profile', 'Profile settings');
    await waitFor(() => app.evaluate(`!!document.querySelector('input[placeholder="alice"]')`), 'profile name field');
    await app.evaluate(setFieldByPlaceholderExpression('alice', 'browseralice'));
    await app.evaluate(setFieldByPlaceholderExpression('Alice BCH', 'Browser Alice'));
    await app.evaluate(setFieldByPlaceholderExpression('https://example.com', 'https://browser.example.com'));
    await app.evaluate(setFieldByPlaceholderExpression('q... (CashAddr format)', TEST_BCH_ADDRESS));
    await app.evaluate(checkLabelCheckboxExpression('Bot account'));
    await app.evaluate(setSelectorValueExpression('input[aria-label="Birthday year"]', '1990'));
    await app.evaluate(setSelectorValueExpression('input[aria-label="Birthday month"]', '5'));
    await app.evaluate(setSelectorValueExpression('input[aria-label="Birthday day"]', '14'));
    await app.evaluate(clickButtonExpression('Save Profile'));
    const profileEvent = await waitForRelayEvent(relay, (event) => {
      if (event.kind !== 0 || event.pubkey !== TEST_WALLET.pubkey) return false;
      try {
        const profile = JSON.parse(event.content);
        return profile.name === 'browseralice'
          && profile.display_name === 'Browser Alice'
          && profile.bot === true
          && typeof profile.website === 'string'
          && profile.website.includes('browser.example.com')
          && profile.birthday
          && profile.birthday.year === 1990
          && profile.birthday.month === 5
          && profile.birthday.day === 14
          && profile.bch_address === 'qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a'
          && profile.cashaddr === 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a';
      } catch {
        return false;
      }
    }, 'NIP-24 kind 0 profile event');
    log(`saved profile kind ${profileEvent.kind}`);
    await waitForBodyText(app, 'Saved!', 'profile save completion', 15000);

    await app.evaluate(setFieldByPlaceholderExpression('Working on a BCH project...', 'Shipping BCHNostr browser test'));
    await app.evaluate(clickButtonExpression('Set status'));
    const statusEvent = await waitForRelayEvent(relay, (event) => event.kind === 30315
      && event.pubkey === TEST_WALLET.pubkey
      && event.content === 'Shipping BCHNostr browser test'
      && hasTag(event, 'd', 'general'), 'NIP-38 status event');
    log(`saved status kind ${statusEvent.kind}`);

    await app.evaluate(clickButtonExpression('Add account'));
    await waitFor(() => app.evaluate(`!!document.querySelector('input[placeholder="GitHub username"]')`), 'linked account identity field');
    await app.evaluate(setFieldByPlaceholderExpression('GitHub username', 'bchtest'));
    await app.evaluate(setFieldByPlaceholderExpression('Gist ID', 'a'.repeat(32)));
    await app.evaluate(clickButtonExpression('Save linked accounts'));
    const linkedEvent = await waitForRelayEvent(relay, (event) => event.kind === 10011
      && event.pubkey === TEST_WALLET.pubkey
      && event.tags.some((tag) => tag[0] === 'i' && tag[1] === 'github:bchtest' && tag[2] === 'a'.repeat(32)), 'NIP-39 kind 10011 linked accounts event');
    log(`saved linked accounts kind ${linkedEvent.kind}`);

    await gotoLoggedIn(app, `${vite.baseUrl}/profile/${TEST_WALLET.pubkey}`, 'Profile page');
    await waitForBodyText(app, 'Browser Alice', 'profile display name');
    await waitForBodyText(app, 'May 14, 1990', 'NIP-24 birthday');
    await waitForBodyText(app, 'Shipping BCHNostr browser test', 'NIP-38 status pill');
    await waitForBodyText(app, 'GitHub · bchtest', 'NIP-39 linked account card');
    const profileChecks = await app.evaluate(`(() => {
      const text = document.body.innerText;
      return {
        bot: text.includes('Bot'),
        website: text.includes('browser.example.com'),
        verifiedBadge: [...document.querySelectorAll('span')].some((el) => (el.textContent || '').trim() === 'Verified'),
      };
    })()`);
    if (!profileChecks.bot || !profileChecks.website) {
      throw new Error('Profile page missing NIP-24 fields: ' + JSON.stringify(profileChecks));
    }
    if (profileChecks.verifiedBadge) {
      throw new Error('NIP-39 claim rendered as verified without a proof check');
    }
    log('profile, status and linked account readback verified');

    // ── NIP-7D forum thread + NIP-22 reply ──
    await gotoLoggedIn(app, vite.baseUrl + '/forums', 'Forums page');
    await waitFor(() => app.evaluate(`(() => {
      const normalize = (value) => (value || '').replace(/\\s+/g, ' ').trim();
      return [...document.querySelectorAll('button')].some((button) => normalize(button.textContent) === 'New thread');
    })()`), 'New thread button', 20000);
    await app.evaluate(clickButtonExpression('New thread'));
    await waitFor(() => app.evaluate(`!!document.querySelector('#forum-title')`), 'forum thread form');
    await app.evaluate(setSelectorValueExpression('#forum-title', 'Browser Test Thread'));
    await app.evaluate(setSelectorValueExpression('#forum-content', 'This is a browser test forum thread on BCHNostr.'));
    await app.evaluate(clickButtonExpression('Publish thread'));
    const threadEvent = await waitForRelayEvent(relay, (event) => event.kind === 11
      && event.pubkey === TEST_WALLET.pubkey
      && event.content.includes('browser test forum thread')
      && hasTag(event, 'title', 'Browser Test Thread'), 'NIP-7D forum thread event');
    await waitForBodyText(app, 'Browser Test Thread', 'forum thread rendered');
    await gotoLoggedIn(app, `${vite.baseUrl}/note/${threadEvent.id}`, 'Forum thread page');
    await waitFor(() => app.evaluate(`!![...document.querySelectorAll('textarea')].find((el) => el.placeholder === 'Post your reply…')`), 'forum reply textarea');
    await app.evaluate(setFieldByPlaceholderExpression('Post your reply…', 'Forum reply from local signer'));
    await app.evaluate(clickButtonExpression('Reply'));
    await waitForRelayEvent(relay, (event) => event.kind === 1111
      && event.pubkey === TEST_WALLET.pubkey
      && event.content === 'Forum reply from local signer'
      && hasTag(event, 'K', '11')
      && event.tags.some((tag) => tag[0] === 'E' && tag[1] === threadEvent.id), 'NIP-22 forum reply event');
    await waitForBodyText(app, 'Forum reply from local signer', 'forum reply rendered');
    log('NIP-7D thread and NIP-22 reply verified');

    // ── NIP-54 wiki article + redirect ──
    await gotoLoggedIn(app, vite.baseUrl + '/wiki', 'Wiki page');
    await waitForBodyText(app, 'BCH Wiki', 'Wiki heading');
    await app.evaluate(clickButtonExpression('Article'));
    await waitFor(() => app.evaluate(`!!document.querySelector('#wiki-title')`), 'wiki article form');
    await app.evaluate(setSelectorValueExpression('#wiki-title', 'Browser Wiki'));
    await app.evaluate(setSelectorValueExpression('#wiki-d', 'browser-wiki'));
    await app.evaluate(setSelectorValueExpression('#wiki-summary', 'Wiki summary from browser test'));
    await app.evaluate(setSelectorValueExpression('#wiki-content', '**Browser** wiki content with [link](https://example.com).'));
    await app.evaluate(clickButtonExpression('Publish article'));
    const wikiEvent = await waitForRelayEvent(relay, (event) => event.kind === 30818
      && event.pubkey === TEST_WALLET.pubkey
      && hasTag(event, 'd', 'browser-wiki')
      && hasTag(event, 'title', 'Browser Wiki'), 'NIP-54 wiki article event');
    await gotoLoggedIn(app, `${vite.baseUrl}/wiki/browser-wiki`, 'Wiki article page');
    await waitForBodyText(app, 'Browser wiki content', 'wiki article content');
    const wikiStrong = await app.evaluate(`[...document.querySelectorAll('strong')].some((el) => (el.textContent || '').trim() === 'Browser')`);
    if (!wikiStrong) throw new Error('Wiki Djot strong rendering missing');
    await gotoLoggedIn(app, vite.baseUrl + '/wiki', 'Wiki page for redirect');
    await app.evaluate(clickButtonExpression('Redirect'));
    await waitFor(() => app.evaluate(`!!document.querySelector('#wiki-redirect-d')`), 'wiki redirect form');
    await app.evaluate(setSelectorValueExpression('#wiki-redirect-d', 'browser-wiki-redirect'));
    await waitFor(() => app.evaluate(`[...document.querySelectorAll('#wiki-target option')].some((el) => el.value === 'browser-wiki')`), 'wiki target option');
    await app.evaluate(setSelectorValueExpression('#wiki-target', 'browser-wiki'));
    await app.evaluate(clickButtonExpression('Publish redirect'));
    await waitForRelayEvent(relay, (event) => event.kind === 30819
      && event.pubkey === TEST_WALLET.pubkey
      && hasTag(event, 'd', 'browser-wiki-redirect'), 'NIP-54 wiki redirect event');
    await gotoLoggedIn(app, `${vite.baseUrl}/wiki/browser-wiki-redirect`, 'Wiki redirect page');
    await waitForBodyText(app, 'Browser wiki content', 'wiki redirect resolved content');
    log(`NIP-54 article ${wikiEvent.id.slice(0, 8)} and redirect verified`);

    // ── NIP-34 repo announcement + issue + status ──
    await gotoLoggedIn(app, vite.baseUrl + '/git', 'Git page');
    await waitForBodyText(app, 'BCH Git', 'Git heading');
    await app.evaluate(clickButtonExpression('Announce repo'));
    await waitFor(() => app.evaluate(`!!document.querySelector('#git-d')`), 'git repo form');
    await app.evaluate(setSelectorValueExpression('#git-d', 'browser-repo'));
    await app.evaluate(setSelectorValueExpression('#git-name', 'Browser Repo'));
    await app.evaluate(setSelectorValueExpression('#git-desc', 'Repo from browser test'));
    await app.evaluate(setSelectorValueExpression('#git-clone', 'https://example.com/browser-repo.git'));
    await app.evaluate(setSelectorValueExpression('#git-web', 'https://example.com/browser-repo'));
    await app.evaluate(setSelectorValueExpression('#git-relays', relay.url));
    await app.evaluate(setSelectorValueExpression('#git-topics', 'browser,test'));
    await app.evaluate(clickButtonExpression('Announce repository'));
    const repoEvent = await waitForRelayEvent(relay, (event) => event.kind === 30617
      && event.pubkey === TEST_WALLET.pubkey
      && hasTag(event, 'd', 'browser-repo')
      && hasTag(event, 'name', 'Browser Repo'), 'NIP-34 repo event');
    await waitForBodyText(app, 'Browser Repo', 'git repo rendered');
    await gotoLoggedIn(app, `${vite.baseUrl}/git/${TEST_WALLET.pubkey}/browser-repo`, 'Git repo page');
    await waitForBodyText(app, 'Repo from browser test', 'git repo page loaded');
    await app.evaluate(clickButtonExpression('Issue'));
    await waitFor(() => app.evaluate(`!![...document.querySelectorAll('input')].find((el) => el.placeholder === 'Subject')`), 'git issue form');
    await app.evaluate(setFieldByPlaceholderExpression('Subject', 'Browser Issue'));
    await app.evaluate(setFieldByPlaceholderExpression('Describe the issue…', 'Issue body from browser test'));
    await app.evaluate(clickButtonExpression('Publish issue'));
    const issueEvent = await waitForRelayEvent(relay, (event) => event.kind === 1621
      && event.pubkey === TEST_WALLET.pubkey
      && event.content === 'Issue body from browser test'
      && hasTag(event, 'subject', 'Browser Issue'), 'NIP-34 issue event');
    await waitForBodyText(app, 'Browser Issue', 'git issue rendered');
    await waitFor(() => app.evaluate(`!!document.querySelector('select[aria-label="Set status"]')`), 'git status selector');
    await app.evaluate(setSelectorValueExpression('select[aria-label="Set status"]', '1631'));
    await waitForRelayEvent(relay, (event) => event.kind === 1631
      && event.pubkey === TEST_WALLET.pubkey
      && event.tags.some((tag) => tag[0] === 'e' && tag[1] === issueEvent.id), 'NIP-34 status event');
    await waitForBodyText(app, 'Resolved', 'git issue resolved status');
    log(`NIP-34 repo ${repoEvent.id.slice(0, 8)}, issue and status verified`);

    // ── NIP-CD slash command definition, install and tester ──
    await gotoLoggedIn(app, vite.baseUrl + '/commands', 'Commands page');
    await waitForBodyText(app, 'Slash Commands', 'Commands heading');
    await app.evaluate(clickButtonExpression('Publish'));
    await waitFor(() => app.evaluate(`!!document.querySelector('#cmd-d')`), 'command publish form');
    await app.evaluate(setSelectorValueExpression('#cmd-d', 'browser-ping'));
    await app.evaluate(setSelectorValueExpression('#cmd-trigger', 'ping'));
    await app.evaluate(setSelectorValueExpression('#cmd-title', 'Browser Ping'));
    await app.evaluate(setSelectorValueExpression('#cmd-desc', 'Pings from browser test'));
    await app.evaluate(setFieldByPlaceholderExpression('name', 'target'));
    await app.evaluate(setFieldByPlaceholderExpression('label', 'Target'));
    await app.evaluate(clickButtonExpression('Publish definition'));
    await waitForRelayEvent(relay, (event) => event.kind === 31992
      && event.pubkey === TEST_WALLET.pubkey
      && hasTag(event, 'd', 'browser-ping')
      && hasTag(event, 'command', 'ping'), 'NIP-CD command event');
    await waitForBodyText(app, 'Browser Ping', 'command definition rendered');
    await app.evaluate(clickButtonExpression('Install'));
    await waitForRelayEvent(relay, (event) => event.kind === 10992
      && event.pubkey === TEST_WALLET.pubkey
      && event.tags.some((tag) => tag[0] === 'a' && tag[1] === `31992:${TEST_WALLET.pubkey}:browser-ping`), 'NIP-CD installed list event');
    await app.evaluate(setFieldByPlaceholderExpression('/ban@nostr:npub1... nostr:npub1... repeatedly spamming links', '/ping hello'));
    await waitFor(() => app.evaluate(`(() => {
      const el = document.querySelector('[data-testid="slash-invocation"]');
      return !!el && el.textContent.includes('/ping') && el.textContent.includes('hello');
    })()`), 'slash invocation tester chip');
    log('NIP-CD definition, install list and invocation chip verified');

    // ── NIP-B0 web bookmark add + delete ──
    await gotoLoggedIn(app, vite.baseUrl + '/bookmarks', 'Bookmarks page');
    await waitFor(() => app.evaluate(`(() => {
      const normalize = (value) => (value || '').replace(/\\s+/g, ' ').trim();
      return [...document.querySelectorAll('button')].some((button) => normalize(button.textContent) === 'Web');
    })()`), 'Bookmarks Web tab button', 20000);
    await app.evaluate(clickButtonExpression('Web'));
    await waitFor(() => app.evaluate(`!![...document.querySelectorAll('input')].find((el) => el.placeholder && el.placeholder.startsWith('https://example.com/page'))`), 'bookmark URL field');
    await app.evaluate(setFieldByPlaceholderExpression('https://example.com/page (http:// kept as-is)', 'https://browser.example.com/bookmark'));
    await app.evaluate(setFieldByPlaceholderExpression('Title (optional)', 'Browser Bookmark'));
    await app.evaluate(setFieldByPlaceholderExpression('Description (optional)', 'Saved from local signer'));
    await app.evaluate(setFieldByPlaceholderExpression('Topics / tags (comma separated, optional)', 'browser, test'));
    await app.evaluate(clickButtonExpression('Add bookmark'));
    const bookmarkEvent = await waitForRelayEvent(relay, (event) => event.kind === 39701
      && event.pubkey === TEST_WALLET.pubkey
      && hasTag(event, 'd', 'browser.example.com/bookmark')
      && hasTag(event, 'title', 'Browser Bookmark'), 'NIP-B0 bookmark event');
    await waitForBodyText(app, 'Browser Bookmark', 'bookmark rendered');
    await app.evaluate('window.confirm = () => true; true');
    await app.evaluate(clickSelectorExpression('button[title="Delete web bookmark"]'));
    await waitForRelayEvent(relay, (event) => event.kind === 5
      && event.pubkey === TEST_WALLET.pubkey
      && event.tags.some((tag) => tag[0] === 'a' && tag[1] === `39701:${TEST_WALLET.pubkey}:browser.example.com/bookmark`), 'NIP-B0 bookmark deletion event');
    await waitFor(() => app.evaluate(`!document.body.innerText.includes('Browser Bookmark')`), 'bookmark deleted from UI');
    log(`NIP-B0 bookmark ${bookmarkEvent.id.slice(0, 8)} add and delete verified`);

    // ── NIP-5A settings manifests ──
    await gotoLoggedIn(app, vite.baseUrl + '/settings?tab=media', 'Settings media');
    await waitForBodyText(app, 'Nsites (NIP-5A)', 'NIP-5A section');
    await waitForBodyText(app, 'Browser Nsite', 'seed NIP-5A manifest');
    const nsiteLink = await app.evaluate(`(() => {
      const link = [...document.querySelectorAll('a')]
        .find((el) => (el.getAttribute('aria-label') || '').includes('Browser Nsite'));
      return link ? link.getAttribute('href') : null;
    })()`);
    if (!nsiteLink || !nsiteLink.includes('nsite.lol')) {
      throw new Error(`NIP-5A manifest link missing: ${nsiteLink}`);
    }
    log('NIP-5A manifest display verified');

    // ── NIP-66 relay liveness panel ──
    await gotoLoggedIn(app, vite.baseUrl + '/settings?tab=relays', 'Settings relays');
    await waitForBodyText(app, relay.url, 'configured relay row');
    await waitFor(() => app.evaluate(`!!document.querySelector('button[title="Relay information (NIP-11)"]')`), 'relay info button');
    await app.evaluate(clickSelectorExpression('button[title="Relay information (NIP-11)"]'));
    await waitForBodyText(app, 'RELAY LIVENESS (NIP-66)', 'NIP-66 liveness panel');
    await waitForBodyText(app, 'Consensus from 2 fresh monitors', 'NIP-66 consensus');
    await waitForBodyText(app, 'Median RTT: open 150 ms', 'NIP-66 median RTT');
    log('NIP-66 liveness consensus verified');

    // ── NIP-29 relay groups, NIP-42 AUTH, join and chat ──
    await gotoLoggedIn(app, vite.baseUrl + '/relay-groups', 'Relay groups page');
    await waitForBodyText(app, 'Relay Groups', 'Relay groups heading');
    await waitForBodyText(app, 'Pizza Club', 'NIP-29 group metadata');
    await waitFor(() => app.evaluate(`!!document.querySelector('textarea[placeholder="Write a message to this group..."]')`), 'NIP-29 group composer');
    await waitFor(() => relay.authEvents.length > 0, 'NIP-42 AUTH event on relay', 15000);
    const authEvent = relay.authEvents[0];
    if (authEvent.kind !== 22242 || authEvent.pubkey !== TEST_WALLET.pubkey || !verifyEvent(authEvent)) {
      throw new Error('NIP-42 AUTH event invalid');
    }
    await waitForBodyText(app, 'Admin moderation', 'NIP-29 admin panel');
    await waitFor(() => app.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')]
        .find((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim() === 'Request to join (9021)');
      return !!button && !button.disabled;
    })()`), 'NIP-29 join button');
    await app.evaluate(clickButtonExpression('Request to join (9021)'));
    await waitForRelayEvent(relay, (event) => event.kind === 9021
      && event.pubkey === TEST_WALLET.pubkey
      && hasTag(event, 'h', 'pizza'), 'NIP-29 join request event');
    await waitForBodyText(app, 'Relay accepted the event', 'NIP-29 join accepted');
    await app.evaluate(setFieldByPlaceholderExpression('Write a message to this group...', 'Browser relay group message'));
    await waitFor(() => app.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')]
        .find((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim() === 'Send');
      return !!button && !button.disabled;
    })()`), 'NIP-29 send button');
    await app.evaluate(clickButtonExpression('Send'));
    await waitForRelayEvent(relay, (event) => event.kind === 9
      && event.pubkey === TEST_WALLET.pubkey
      && event.content === 'Browser relay group message'
      && hasTag(event, 'h', 'pizza'), 'NIP-29 group message event');
    await waitForBodyText(app, 'Browser relay group message', 'NIP-29 message rendered');
    await gotoLoggedIn(app, vite.baseUrl + '/relay-groups', 'Relay groups reload');
    await waitForBodyText(app, 'Pizza Club', 'NIP-29 group metadata after reload');
    await waitForBodyText(app, 'Browser relay group message', 'NIP-29 message readback after reload');
    log('NIP-29 group discovery, NIP-42 AUTH, join and chat readback verified');

    // ── Dedicated wallet key and non-zero NIP-06 account logins ──
    await runIsolatedWalletScenario(cdp, vite, relay, {
      name: 'dedicated',
      query: '?mode=dedicated',
      mode: 'dedicated',
      expectedPath: null,
      message: 'Hello from a dedicated wallet key on BCHNostr',
      editMessage: 'Edited hello from a dedicated wallet key on BCHNostr',
    });
    await runIsolatedWalletScenario(cdp, vite, relay, {
      name: 'nip06-account-1',
      query: '?mode=nip06&account=1',
      mode: 'nip06',
      accountIndex: 1,
      expectedPath: "m/44'/1237'/1'/0/0",
      expectedPubkey: TEST_WALLET_ACCOUNT_1.pubkey,
      message: 'Hello from NIP-06 account 1 on BCHNostr',
    });

    log('PASS ALL');
  } catch (error) {
    log('FAILED:', error instanceof Error ? error.message : String(error));
    if (appLogs.length > 0) {
      const appErrors = appLogs.filter((line) => /error|exception|failed/i.test(line));
      if (appErrors.length > 0) log('app error logs:\n' + appErrors.slice(-30).join('\n'));
      log('app logs tail:\n' + appLogs.slice(-50).join('\n'));
    }
    if (walletLogs.length > 0) {
      log('wallet logs tail:\n' + walletLogs.slice(-20).join('\n'));
    }
    if (vite) {
      log('vite output tail:\n' + vite.output.join('').slice(-2000));
    }
    throw error;
  } finally {
    if (cdp) cdp.close();
    if (chrome) await chrome.close();
    if (vite) await vite.close();
    if (relay) await relay.close();
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
