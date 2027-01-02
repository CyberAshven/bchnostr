#!/usr/bin/env node
// Generate a NIP-5A nsite manifest event template from dist/ and .nsite/config.json.
//
// Usage:
//   node scripts/nsite-manifest.mjs [--dist dist] [--config .nsite/config.json]
//                                   [--out dist/nsite-manifest.json] [--stdout]
//                                   [--pubkey <64-hex>] [--help]
//
// The output is an unsigned event template { kind, content, tags, created_at }
// ready to be signed and published by an nsite publishing tool.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_KIND = 15128;
const NAMED_KIND = 35128;
const MAX_FILES = 5000;

function fail(message) {
  console.error(`nsite-manifest: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { dist: 'dist', config: '.nsite/config.json', out: null, stdout: false, pubkey: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dist') args.dist = argv[++i] ?? '';
    else if (arg === '--config') args.config = argv[++i] ?? '';
    else if (arg === '--out') args.out = argv[++i] ?? '';
    else if (arg === '--stdout') args.stdout = true;
    else if (arg === '--pubkey') args.pubkey = argv[++i] ?? '';
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/nsite-manifest.mjs [--dist dist] [--config .nsite/config.json] [--out dist/nsite-manifest.json] [--stdout] [--pubkey <64-hex>]');
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  if (!args.dist) fail('--dist requires a directory');
  if (!args.config) fail('--config requires a file');
  if (args.pubkey !== null && !/^[0-9a-f]{64}$/i.test(args.pubkey)) fail('--pubkey must be 64 hex characters');
  return args;
}

function isValidNamedIdentifier(value) {
  return typeof value === 'string' && /^[a-z0-9-]{1,13}$/.test(value) && !value.endsWith('-');
}

function isValidPath(value) {
  if (typeof value !== 'string' || value.length < 2 || value.length > 1024) return false;
  if (!value.startsWith('/')) return false;
  if (/[\s\\?#\u0000-\u001f\u007f]/.test(value)) return false;
  const segments = value.slice(1).split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return false;
  const filename = segments[segments.length - 1];
  return /^[^/]+\.[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(filename);
}

function normalizeServer(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1024 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

function normalizeSource(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1024 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (/^https:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) return null;
      return trimmed;
    } catch {
      return null;
    }
  }
  if (/^nostr:\/\//i.test(trimmed)) return trimmed;
  return null;
}

function collectFiles(dir, relative = '', out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      collectFiles(full, rel, out);
    } else if (entry.isFile()) {
      out.push({ full, rel, manifestPath: `/${rel}` });
      if (out.length > MAX_FILES + 1) fail(`dist has more than ${MAX_FILES} files`);
    }
  }
  return out;
}

function aggregateHash(paths) {
  const lines = paths.map((entry) => `${entry.sha256} ${entry.path}\n`).sort();
  return crypto.createHash('sha256').update(lines.join(''), 'utf8').digest('hex');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const distDir = path.resolve(args.dist);
  const configPath = path.resolve(args.config);
  if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) fail(`dist directory not found: ${args.dist}`);
  if (!fs.existsSync(configPath)) fail(`config not found: ${args.config}`);

  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    fail(`could not read config JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('config must be a JSON object');

  const named = typeof config.id === 'string' && config.id.trim() !== '';
  if (named && !isValidNamedIdentifier(config.id.trim())) {
    fail('config id must match ^[a-z0-9-]{1,13}$ and must not end with - for a named nsite (or omit it for a root site)');
  }

  const outPath = path.resolve(args.out || path.join(distDir, 'nsite-manifest.json'));
  const outRelative = path.relative(distDir, outPath).split(path.sep).join('/');
  const skipPath = outRelative && !outRelative.startsWith('..') && !path.isAbsolute(outRelative)
    ? `/${outRelative}`
    : null;

  const files = collectFiles(distDir)
    .filter((entry) => !skipPath || entry.manifestPath !== skipPath)
    .filter((entry) => !entry.rel.endsWith('.map'));
  if (files.length === 0) fail('no files found in dist');
  if (files.length > MAX_FILES) fail(`dist has more than ${MAX_FILES} files`);

  const paths = files.map((entry) => {
    if (!isValidPath(entry.manifestPath)) fail(`invalid nsite path from dist: ${entry.manifestPath}`);
    const bytes = fs.readFileSync(entry.full);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    return { path: entry.manifestPath, sha256 };
  }).sort((a, b) => a.path.localeCompare(b.path));

  const aggregate = aggregateHash(paths);
  const tags = [];
  if (named) tags.push(['d', config.id.trim()]);
  for (const entry of paths) tags.push(['path', entry.path, entry.sha256]);
  tags.push(['x', aggregate, 'aggregate']);

  const title = typeof config.title === 'string' ? config.title.trim().slice(0, 200) : '';
  if (title) tags.push(['title', title]);
  const description = typeof config.description === 'string' ? config.description.trim().slice(0, 1000) : '';
  if (description) tags.push(['description', description]);
  const source = normalizeSource(config.source);
  if (source) tags.push(['source', source]);

  const servers = Array.isArray(config.servers) ? config.servers : [];
  const seenServers = new Set();
  for (const raw of servers) {
    const server = normalizeServer(raw);
    if (!server) fail(`invalid https Blossom server in config.servers: ${String(raw)}`);
    if (seenServers.has(server)) continue;
    seenServers.add(server);
    tags.push(['server', server]);
    if (seenServers.size >= 20) break;
  }
  if (Array.isArray(config.apps)) {
    for (const app of config.apps.slice(0, 50)) {
      if (!app || typeof app !== 'object') continue;
      if (typeof app.address === 'string' && typeof app.relay === 'string' && /^wss:\/\/\S+$/i.test(app.relay)) {
        tags.push(['app', app.address, app.relay]);
      }
    }
  }

  const manifest = {
    kind: named ? NAMED_KIND : ROOT_KIND,
    content: '',
    tags,
    created_at: Math.floor(Date.now() / 1000),
  };
  if (args.pubkey) manifest.pubkey = args.pubkey.toLowerCase();
  const json = `${JSON.stringify(manifest, null, 2)}\n`;

  if (args.stdout) {
    process.stdout.write(json);
    return;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, json);
  console.log(`nsite-manifest: wrote ${path.relative(process.cwd(), outPath)}`);
  console.log(`  kind       : ${manifest.kind}${named ? ` (named "${config.id.trim()}")` : ' (root)'}`);
  console.log(`  files      : ${paths.length}`);
  console.log(`  aggregate  : ${aggregate}`);
  console.log(`  servers    : ${seenServers.size}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
