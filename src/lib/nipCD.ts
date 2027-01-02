// NIP-CD Slash Commands: kind 31992 definitions, kind 10992 installed list,
// scope matching, invocation + typed argument parsing. Parser only; never executes.

import { nip19 } from 'nostr-tools';

export const SLASH_COMMAND_KIND = 31992;
export const INSTALLED_COMMANDS_KIND = 10992;

export const SLASH_ARG_TYPES = [
  'pubkey', 'event', 'address', 'relay', 'number', 'bool', 'enum', 'word', 'text',
] as const;
export type SlashArgType = typeof SLASH_ARG_TYPES[number];

export const SLASH_MAX_ARGS = 30;
export const SLASH_MAX_CHOICES = 100;
export const SLASH_MAX_SCOPES = 50;
export const SLASH_MAX_TITLE = 120;
export const SLASH_MAX_DESCRIPTION = 2000;

const HEX64 = /^[0-9a-f]{64}$/i;
const COMMAND_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ARG_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const D_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TAG_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BECH32_RE = /^[a-z0-9]+$/i;

export interface SlashArgInput {
  name: string;
  type: SlashArgType;
  required: boolean;
  label: string;
  choices?: string[];
}

export interface SlashArgDef extends SlashArgInput {
  choices?: string[];
}

export interface SlashCommandInput {
  d: string;
  command: string;
  title: string;
  description: string;
  args?: SlashArgInput[];
  scopes?: string[];
  createdAt?: number;
}

export interface SlashCommandDef {
  kind: typeof SLASH_COMMAND_KIND;
  d: string;
  pubkey: string;
  command: string;
  title: string;
  description: string;
  args: SlashArgDef[];
  scopes: string[];
  address: string;
  createdAt: number;
  eventId?: string;
}

export interface SlashTemplate {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface InstalledCommandRef {
  pubkey: string;
  d: string;
  address: string;
  relay?: string;
}

function textField(value: unknown, max: number, label: string, required: true): string;
function textField(value: unknown, max: number, label: string, required: false): string | undefined;
function textField(value: unknown, max: number, label: string, required: boolean): string | undefined {
  if (typeof value !== 'string') {
    if (required) throw new Error(`${label} is required`);
    return undefined;
  }
  const cleaned = value.replace(/[\r\n]+/g, ' ').trim();
  if (!cleaned) {
    if (required) throw new Error(`${label} is required`);
    return undefined;
  }
  if (cleaned.length > max) throw new Error(`${label} is too long`);
  return cleaned;
}

export function isValidSlashD(value: string): boolean {
  return typeof value === 'string' && D_RE.test(value);
}

export function isValidSlashCommand(value: string): boolean {
  return typeof value === 'string' && COMMAND_RE.test(value);
}

export function slashCommandAddress(pubkey: string, d: string): string {
  if (!HEX64.test(pubkey)) throw new Error('Executor pubkey must be 64 hex characters');
  if (!isValidSlashD(d)) throw new Error('Command d tag is invalid');
  return `${SLASH_COMMAND_KIND}:${pubkey.toLowerCase()}:${d}`;
}

export function parseSlashCommandAddress(value: string): { pubkey: string; d: string } | null {
  const match = /^(\d+):([0-9a-f]{64}):(.+)$/i.exec(String(value || '').trim());
  if (!match || Number(match[1]) !== SLASH_COMMAND_KIND) return null;
  if (!HEX64.test(match[2]) || !isValidSlashD(match[3])) return null;
  return { pubkey: match[2].toLowerCase(), d: match[3] };
}

function validateArgList(input: readonly SlashArgInput[]): SlashArgDef[] {
  if (!Array.isArray(input)) throw new Error('Arguments must be an array');
  if (input.length > SLASH_MAX_ARGS) throw new Error('Too many arguments');
  const out: SlashArgDef[] = [];
  const seenNames = new Set<string>();
  let optionalSeen = false;
  let textSeen = false;

  for (const raw of input) {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid argument definition');
    if (textSeen) throw new Error('Text argument must be last');
    if (typeof raw.name !== 'string' || !ARG_NAME_RE.test(raw.name)) throw new Error('Invalid argument name');
    if (seenNames.has(raw.name)) throw new Error('Duplicate argument name');
    seenNames.add(raw.name);
    if (!SLASH_ARG_TYPES.includes(raw.type)) throw new Error('Invalid argument type');
    if (typeof raw.required !== 'boolean') throw new Error('Argument required flag must be boolean');
    const label = textField(raw.label, 100, 'Argument label', true);

    if (raw.required) {
      if (optionalSeen) throw new Error('Optional arguments must come after required arguments');
    } else {
      if (optionalSeen) throw new Error('At most one optional argument is allowed');
      optionalSeen = true;
    }

    let choices: string[] | undefined;
    if (raw.type === 'enum') {
      if (!Array.isArray(raw.choices) || raw.choices.length === 0) {
        throw new Error('Enum arguments require at least one choice');
      }
      if (raw.choices.length > SLASH_MAX_CHOICES) throw new Error('Too many enum choices');
      const seen = new Set<string>();
      choices = [];
      for (const choice of raw.choices) {
        if (typeof choice !== 'string' || !choice.trim() || choice.length > 100 || /[\r\n\t]/.test(choice)) {
          throw new Error('Invalid enum choice');
        }
        if (!seen.has(choice)) {
          seen.add(choice);
          choices.push(choice);
        }
      }
    } else if (raw.choices && raw.choices.length > 0) {
      throw new Error('Choices apply to enum arguments only');
    }

    if (raw.type === 'text') textSeen = true;
    out.push({
      name: raw.name,
      type: raw.type,
      required: raw.required,
      label,
      ...(choices ? { choices } : {}),
    });
  }
  return out;
}

export type SlashScope =
  | { type: 'kind'; kind: number; raw: string }
  | { type: 'relay'; url: string; raw: string }
  | { type: 'author'; pubkey: string; raw: string }
  | { type: 'tag'; name: string; value?: string; raw: string };

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isValidRelayUrl(value: string): boolean {
  if (typeof value !== 'string' || !value.trim() || /\s/.test(value)) return false;
  try {
    const url = new URL(value.trim());
    return (url.protocol === 'wss:' || url.protocol === 'ws:') && !!url.hostname;
  } catch {
    return false;
  }
}

export function parseSlashScope(input: string): SlashScope | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw) return null;
  if (raw.startsWith('kind:')) {
    const value = raw.slice('kind:'.length);
    if (!/^\d+$/.test(value)) return null;
    const kind = Number(value);
    if (!Number.isSafeInteger(kind) || kind < 0) return null;
    return { type: 'kind', kind, raw: `kind:${kind}` };
  }
  if (raw.startsWith('relay:')) {
    const url = raw.slice('relay:'.length).trim();
    if (!isValidRelayUrl(url)) return null;
    return { type: 'relay', url, raw: `relay:${url}` };
  }
  if (raw.startsWith('author:')) {
    const pubkey = raw.slice('author:'.length).trim();
    if (!HEX64.test(pubkey)) return null;
    return { type: 'author', pubkey: pubkey.toLowerCase(), raw: `author:${pubkey.toLowerCase()}` };
  }
  if (raw.startsWith('tag:')) {
    const rest = raw.slice('tag:'.length);
    if (!rest) return null;
    const colon = rest.indexOf(':');
    const name = colon === -1 ? rest : rest.slice(0, colon);
    if (!TAG_NAME_RE.test(name)) return null;
    if (colon === -1) return { type: 'tag', name, raw: `tag:${name}` };
    const value = rest.slice(colon + 1);
    if (!value || value.length > 500 || hasControlChars(value)) return null;
    return { type: 'tag', name, value, raw: `tag:${name}:${value}` };
  }
  return null;
}

function validateScopes(input: readonly string[] | undefined): string[] {
  if (!input) return [];
  if (!Array.isArray(input)) throw new Error('Scopes must be an array');
  if (input.length > SLASH_MAX_SCOPES) throw new Error('Too many scopes');
  const out: string[] = [];
  for (const scope of input) {
    const parsed = parseSlashScope(scope);
    if (!parsed) throw new Error(`Invalid scope: ${String(scope)}`);
    if (!out.includes(parsed.raw)) out.push(parsed.raw);
  }
  return out;
}

export function buildSlashCommandTemplate(input: SlashCommandInput): SlashTemplate {
  if (!input || typeof input !== 'object') throw new Error('Slash command input is required');
  if (typeof input.d !== 'string' || !isValidSlashD(input.d)) throw new Error('Command d tag is required and must be safe (1-128 chars)');
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  if (!command) throw new Error('Command trigger is required');
  if (command.startsWith('/')) throw new Error('Command trigger must not include a leading slash');
  if (!isValidSlashCommand(command)) throw new Error('Command trigger may contain letters, digits, dot, dash and underscore');
  const title = textField(input.title, SLASH_MAX_TITLE, 'Command title', true);
  const description = textField(input.description, SLASH_MAX_DESCRIPTION, 'Command description', true);
  const args = validateArgList(input.args || []);
  const scopes = validateScopes(input.scopes || []);
  const tags: string[][] = [
    ['d', input.d],
    ['command', command],
    ['title', title],
    ['description', description],
  ];
  for (const arg of args) {
    tags.push(['arg', arg.name, arg.type, arg.required ? 'required' : 'optional', arg.label, ...(arg.choices || [])]);
  }
  for (const scope of scopes) tags.push(['s', scope]);
  return {
    kind: SLASH_COMMAND_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

function parseArgTag(tag: string[]): SlashArgInput | null {
  if (tag[0] !== 'arg' || tag.length < 5) return null;
  const name = tag[1];
  const type = tag[2] as SlashArgType;
  const req = tag[3];
  const label = tag[4];
  if (req !== 'required' && req !== 'optional') return null;
  const choices = tag.slice(5);
  return {
    name,
    type,
    required: req === 'required',
    label,
    ...(choices.length > 0 ? { choices } : {}),
  };
}

export function parseSlashCommand(event: {
  kind?: number;
  tags?: string[][];
  content?: string;
  created_at?: number;
  pubkey?: string;
  id?: string;
}): SlashCommandDef | null {
  if (event.kind !== SLASH_COMMAND_KIND || !Array.isArray(event.tags)) return null;
  if (!event.pubkey || !HEX64.test(event.pubkey)) return null;
  if (event.content !== undefined && (typeof event.content !== 'string' || event.content.length > 1024)) return null;
  const tags = event.tags.filter((t): t is string[] => Array.isArray(t) && t.every((v) => typeof v === 'string'));
  const d = tags.find((t) => t[0] === 'd')?.[1];
  if (!d || !isValidSlashD(d)) return null;
  const command = tags.find((t) => t[0] === 'command')?.[1];
  if (!command || !isValidSlashCommand(command)) return null;
  const titleRaw = tags.find((t) => t[0] === 'title')?.[1];
  const descriptionRaw = tags.find((t) => t[0] === 'description')?.[1];
  if (!titleRaw || !descriptionRaw) return null;
  let title: string;
  let description: string;
  try {
    title = textField(titleRaw, SLASH_MAX_TITLE, 'Command title', true);
    description = textField(descriptionRaw, SLASH_MAX_DESCRIPTION, 'Command description', true);
  } catch {
    return null;
  }

  const argTags = tags.filter((t) => t[0] === 'arg');
  if (argTags.length > SLASH_MAX_ARGS) return null;
  const rawArgs: SlashArgInput[] = [];
  for (const tag of argTags) {
    const parsed = parseArgTag(tag);
    if (!parsed) return null;
    rawArgs.push(parsed);
  }
  let args: SlashArgDef[];
  try {
    args = validateArgList(rawArgs);
  } catch {
    return null;
  }

  const scopeTags = tags.filter((t) => t[0] === 's');
  if (scopeTags.length > SLASH_MAX_SCOPES) return null;
  const scopes: string[] = [];
  for (const tag of scopeTags) {
    if (typeof tag[1] !== 'string') return null;
    const parsed = parseSlashScope(tag[1]);
    if (!parsed) return null;
    if (!scopes.includes(parsed.raw)) scopes.push(parsed.raw);
  }

  const pubkey = event.pubkey.toLowerCase();
  return {
    kind: SLASH_COMMAND_KIND,
    d,
    pubkey,
    command,
    title,
    description,
    args,
    scopes,
    address: slashCommandAddress(pubkey, d),
    createdAt: typeof event.created_at === 'number' ? event.created_at : 0,
    ...(event.id && HEX64.test(event.id) ? { eventId: event.id.toLowerCase() } : {}),
  };
}

// ── Installed slash commands (kind 10992) ────────────────────────────

export function parseInstalledCommandTags(tags: readonly string[][] | undefined): InstalledCommandRef[] {
  if (!Array.isArray(tags)) return [];
  const out: InstalledCommandRef[] = [];
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag[0] !== 'a' || typeof tag[1] !== 'string') continue;
    const parsed = parseSlashCommandAddress(tag[1]);
    if (!parsed) continue;
    const relayRaw = typeof tag[2] === 'string' ? tag[2].trim() : '';
    if (relayRaw && !isValidRelayUrl(relayRaw)) continue;
    const address = slashCommandAddress(parsed.pubkey, parsed.d);
    if (out.some((entry) => entry.address === address)) continue;
    out.push({ ...parsed, address, ...(relayRaw ? { relay: relayRaw } : {}) });
    if (out.length >= 500) break;
  }
  return out;
}

export function buildInstalledCommandsTemplate(entries: readonly InstalledCommandRef[], createdAt?: number): SlashTemplate {
  if (!Array.isArray(entries)) throw new Error('Installed commands must be an array');
  if (entries.length > 500) throw new Error('Too many installed commands');
  const tags: string[][] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid installed command entry');
    const parsed = parseSlashCommandAddress(entry.address)
      || (() => {
        try { return { pubkey: entry.pubkey.toLowerCase(), d: entry.d }; } catch { return null; }
      })();
    if (!parsed || !HEX64.test(parsed.pubkey) || !isValidSlashD(parsed.d)) {
      throw new Error('Invalid installed command address');
    }
    const address = slashCommandAddress(parsed.pubkey, parsed.d);
    if (seen.has(address)) continue;
    seen.add(address);
    const tag = ['a', address];
    if (entry.relay) {
      if (!isValidRelayUrl(entry.relay)) throw new Error('Invalid installed command relay URL');
      tag.push(entry.relay.trim());
    }
    tags.push(tag);
  }
  return {
    kind: INSTALLED_COMMANDS_KIND,
    content: '',
    tags,
    created_at: createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseInstalledCommands(event: {
  kind?: number;
  tags?: string[][];
}): InstalledCommandRef[] | null {
  if (event.kind !== INSTALLED_COMMANDS_KIND || !Array.isArray(event.tags)) return null;
  return parseInstalledCommandTags(event.tags);
}

// ── Scope matching ───────────────────────────────────────────────────

function canonicalRelay(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
      return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/$/, '')}${parsed.search}`;
    }
  } catch {
    // fall through
  }
  return trimmed.toLowerCase().replace(/\/$/, '');
}

export interface SlashEventContext {
  kind?: number;
  pubkey?: string;
  tags?: readonly string[][];
}

export interface SlashScopeMatchOptions {
  /** The relay URL of the event, when known. */
  relay?: string;
}

/**
 * Match an event against a definition's scopes:
 * same type are alternatives (tag scopes grouped by tag name), different
 * types are ANDed, absent types are unrestricted.
 */
export function matchesSlashScopes(
  scopes: readonly string[],
  event: SlashEventContext,
  options?: SlashScopeMatchOptions,
): boolean {
  if (!Array.isArray(scopes) || scopes.length === 0) return true;
  const parsed = scopes.map(parseSlashScope).filter((s): s is SlashScope => s !== null);
  if (parsed.length === 0) return true;

  const kindScopes = parsed.filter((s): s is Extract<SlashScope, { type: 'kind' }> => s.type === 'kind');
  const authorScopes = parsed.filter((s): s is Extract<SlashScope, { type: 'author' }> => s.type === 'author');
  const relayScopes = parsed.filter((s): s is Extract<SlashScope, { type: 'relay' }> => s.type === 'relay');
  const tagScopes = parsed.filter((s): s is Extract<SlashScope, { type: 'tag' }> => s.type === 'tag');

  if (kindScopes.length > 0) {
    if (typeof event.kind !== 'number') return false;
    if (!kindScopes.some((s) => s.kind === event.kind)) return false;
  }
  if (authorScopes.length > 0) {
    if (!event.pubkey) return false;
    const author = event.pubkey.toLowerCase();
    if (!authorScopes.some((s) => s.pubkey === author)) return false;
  }
  if (relayScopes.length > 0) {
    // Fail closed when the required relay context is unknown.
    if (!options?.relay) return false;
    const relay = canonicalRelay(options.relay);
    if (!relayScopes.some((s) => canonicalRelay(s.url) === relay)) return false;
  }
  if (tagScopes.length > 0) {
    const groups = new Map<string, { anyValue: boolean; values: Set<string> }>();
    for (const scope of tagScopes) {
      const group = groups.get(scope.name) || { anyValue: false, values: new Set<string>() };
      if (scope.value === undefined) group.anyValue = true;
      else group.values.add(scope.value);
      groups.set(scope.name, group);
    }
    const tags = Array.isArray(event.tags) ? event.tags : [];
    for (const [name, group] of groups) {
      let matched = false;
      for (const tag of tags) {
        if (!Array.isArray(tag) || tag[0] !== name || typeof tag[1] !== 'string') continue;
        if (group.anyValue && tag[1].trim() !== '') { matched = true; break; }
        if (group.values.has(tag[1])) { matched = true; break; }
      }
      if (!matched) return false;
    }
  }
  return true;
}

// ── Typed argument parsing ───────────────────────────────────────────

export type SlashArgValue = string | number | boolean;

export type SlashArgParseResult =
  | { ok: true; value: SlashArgValue }
  | { ok: false };

function fail(): SlashArgParseResult {
  return { ok: false };
}

function stripNostrPrefix(raw: string): { value: string; hadPrefix: boolean } {
  if (raw.toLowerCase().startsWith('nostr:')) {
    return { value: raw.slice(6), hadPrefix: true };
  }
  return { value: raw, hadPrefix: false };
}

function parseBech32(raw: string): { type: string; data: unknown } | null {
  try {
    return nip19.decode(raw) as { type: string; data: unknown };
  } catch {
    return null;
  }
}

export function parseSlashArgumentValue(
  type: SlashArgType,
  rawInput: string,
  choices?: readonly string[],
): SlashArgParseResult {
  if (typeof rawInput !== 'string') return fail();
  const raw = rawInput.trim();
  switch (type) {
    case 'pubkey': {
      if (HEX64.test(raw)) return { ok: true, value: raw.toLowerCase() };
      const { value: bare } = stripNostrPrefix(raw);
      if (!BECH32_RE.test(bare)) return fail();
      const decoded = parseBech32(bare);
      if (!decoded) return fail();
      if (decoded.type === 'npub' && typeof decoded.data === 'string' && HEX64.test(decoded.data)) {
        return { ok: true, value: decoded.data.toLowerCase() };
      }
      if (decoded.type === 'nprofile') {
        const data = decoded.data as { pubkey?: unknown };
        if (typeof data?.pubkey === 'string' && HEX64.test(data.pubkey)) {
          return { ok: true, value: data.pubkey.toLowerCase() };
        }
      }
      return fail();
    }
    case 'event': {
      if (HEX64.test(raw)) return { ok: true, value: raw.toLowerCase() };
      const { value: bare } = stripNostrPrefix(raw);
      if (!BECH32_RE.test(bare)) return fail();
      const decoded = parseBech32(bare);
      if (!decoded) return fail();
      if (decoded.type === 'note' && typeof decoded.data === 'string' && HEX64.test(decoded.data)) {
        return { ok: true, value: decoded.data.toLowerCase() };
      }
      if (decoded.type === 'nevent') {
        const data = decoded.data as { id?: unknown };
        if (typeof data?.id === 'string' && HEX64.test(data.id)) {
          return { ok: true, value: data.id.toLowerCase() };
        }
      }
      return fail();
    }
    case 'address': {
      const { value: bare } = stripNostrPrefix(raw);
      if (!BECH32_RE.test(bare)) return fail();
      const decoded = parseBech32(bare);
      if (!decoded || decoded.type !== 'naddr') return fail();
      const data = decoded.data as { kind?: unknown; pubkey?: unknown; identifier?: unknown };
      if (typeof data?.kind !== 'number' || !Number.isInteger(data.kind) || data.kind < 0) return fail();
      if (typeof data.pubkey !== 'string' || !HEX64.test(data.pubkey)) return fail();
      if (typeof data.identifier !== 'string') return fail();
      return { ok: true, value: `${data.kind}:${data.pubkey.toLowerCase()}:${data.identifier}` };
    }
    case 'relay': {
      if (!isValidRelayUrl(raw)) return fail();
      return { ok: true, value: raw };
    }
    case 'number': {
      if (!/^\d{1,18}$/.test(raw)) return fail();
      const value = Number(raw);
      if (!Number.isSafeInteger(value)) return fail();
      return { ok: true, value };
    }
    case 'bool': {
      const lower = raw.toLowerCase();
      if (['true', 'yes', '1', 't', 'y'].includes(lower)) return { ok: true, value: true };
      if (['false', 'no', '0', 'f', 'n'].includes(lower)) return { ok: true, value: false };
      return fail();
    }
    case 'enum': {
      if (!choices || choices.length === 0) return fail();
      if (!choices.includes(raw)) return fail();
      return { ok: true, value: raw };
    }
    case 'word': {
      if (!raw || /\s/.test(raw)) return fail();
      return { ok: true, value: raw };
    }
    case 'text':
      return { ok: true, value: rawInput };
    default:
      return fail();
  }
}

// ── Invocation parsing ───────────────────────────────────────────────

export interface SlashInvocationHead {
  command: string;
  qualifierPubkey?: string;
  /** Remainder after the command and qualifier (leading whitespace skipped). */
  rest: string;
}

/**
 * Parse the `/command[@nostr:<npub>]` head. Only matches at content index 0.
 */
export function parseSlashInvocationHead(content: string): SlashInvocationHead | null {
  if (typeof content !== 'string' || content[0] !== '/') return null;
  let i = 1;
  while (i < content.length && !/\s/.test(content[i]) && content[i] !== '@') i++;
  const command = content.slice(1, i);
  if (!isValidSlashCommand(command)) return null;

  let qualifierPubkey: string | undefined;
  if (content[i] === '@') {
    const match = /^@(?:nostr:)?(npub1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+)/i.exec(content.slice(i));
    if (!match) return null;
    const decoded = parseBech32(match[1]);
    if (!decoded || decoded.type !== 'npub' || typeof decoded.data !== 'string' || !HEX64.test(decoded.data)) {
      return null;
    }
    qualifierPubkey = decoded.data.toLowerCase();
    i += match[0].length;
    // The qualifier must terminate with whitespace or end of content.
    if (i < content.length && !/\s/.test(content[i])) return null;
  } else if (i < content.length && !/\s/.test(content[i])) {
    return null;
  }

  while (i < content.length && /\s/.test(content[i])) i++;
  return {
    command,
    ...(qualifierPubkey ? { qualifierPubkey } : {}),
    rest: content.slice(i),
  };
}

export interface ParsedSlashArg {
  name: string;
  type: SlashArgType;
  raw: string;
  value: SlashArgValue;
}

export interface ParsedSlashInvocation {
  definition: SlashCommandDef;
  command: string;
  qualifierPubkey?: string;
  args: Record<string, SlashArgValue>;
  argList: ParsedSlashArg[];
  content: string;
}

function bindInvocation(
  content: string,
  head: SlashInvocationHead,
  definition: SlashCommandDef,
): ParsedSlashInvocation | null {
  let pos = 0;
  const rest = head.rest;
  const args: Record<string, SlashArgValue> = {};
  const argList: ParsedSlashArg[] = [];

  const skipWs = () => {
    while (pos < rest.length && /\s/.test(rest[pos])) pos++;
  };

  for (const arg of definition.args) {
    if (arg.type === 'text') {
      skipWs();
      const text = rest.slice(pos);
      if (!text) {
        if (arg.required) return null;
        pos = rest.length;
        break;
      }
      args[arg.name] = text;
      argList.push({ name: arg.name, type: arg.type, raw: text, value: text });
      pos = rest.length;
      continue;
    }
    skipWs();
    if (pos >= rest.length) {
      if (arg.required) return null;
      // Optional argument omitted; nothing can follow by validation rules.
      break;
    }
    const start = pos;
    while (pos < rest.length && !/\s/.test(rest[pos])) pos++;
    const token = rest.slice(start, pos);
    const parsed = parseSlashArgumentValue(arg.type, token, arg.choices);
    if (!parsed.ok) return null;
    args[arg.name] = parsed.value;
    argList.push({ name: arg.name, type: arg.type, raw: token, value: parsed.value });
  }

  // If there is no text argument, all remainder must be consumed (whitespace ok).
  const hasTextArg = definition.args.some((a) => a.type === 'text');
  if (!hasTextArg) {
    skipWs();
    if (pos < rest.length) return null;
  }

  return {
    definition,
    command: head.command,
    ...(head.qualifierPubkey ? { qualifierPubkey: head.qualifierPubkey } : {}),
    args,
    argList,
    content,
  };
}

export interface ParseSlashInvocationOptions {
  context?: SlashEventContext;
  relay?: string;
  /** When provided (non-empty), only installed command addresses are matched. */
  installed?: ReadonlyArray<InstalledCommandRef>;
}

/**
 * Parse content beginning at index 0 against all matching definitions.
 * Returns [] when content is not a valid invocation (ordinary text).
 */
export function parseSlashInvocations(
  content: string,
  definitions: readonly SlashCommandDef[],
  options?: ParseSlashInvocationOptions,
): ParsedSlashInvocation[] {
  const head = parseSlashInvocationHead(content);
  if (!head) return [];
  const installedAddresses = options?.installed && options.installed.length > 0
    ? new Set(options.installed.map((i) => i.address))
    : null;

  const out: ParsedSlashInvocation[] = [];
  for (const definition of definitions) {
    if (definition.command !== head.command) continue;
    if (head.qualifierPubkey && definition.pubkey !== head.qualifierPubkey) continue;
    if (installedAddresses && !installedAddresses.has(definition.address)) continue;
    if (options?.context) {
      if (!matchesSlashScopes(definition.scopes, options.context, { relay: options.relay })) continue;
    }
    const parsed = bindInvocation(content, head, definition);
    if (parsed) out.push(parsed);
  }
  return out;
}
