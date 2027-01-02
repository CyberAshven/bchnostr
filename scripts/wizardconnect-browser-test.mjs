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
import { verifyEvent } from 'nostr-tools';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_MESSAGE = 'Hello World from NIP-06 on BCHNostr using WizardConnect';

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
  const server = createHttpsServer({
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
  });
  const wss = new WebSocketServer({ server });
  const events = [];
  const ids = new Set();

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
  const url = `wss://lvh.me:${port}`;
  return {
    url,
    events,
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

async function openPage(cdp, logs, name) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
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
      await waitFor(
        () => page.evaluate('document.readyState === "complete"'),
        `${name} page load`,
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

async function run() {
  const relay = await startRelay();
  let vite;
  let chrome;
  let cdp;
  const appLogs = [];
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
    const pairingUri = await waitFor(
      () => app.evaluate(`(() => {
        const code = [...document.querySelectorAll('code')]
          .map((node) => (node.textContent || '').trim())
          .find((text) => text.startsWith('wiz://'));
        return code || null;
      })()`),
      'WizardConnect pairing URI',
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

    log('PASS');
  } catch (error) {
    log('FAILED:', error instanceof Error ? error.message : String(error));
    if (appLogs.length > 0) {
      log('app logs tail:\n' + appLogs.slice(-30).join('\n'));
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
