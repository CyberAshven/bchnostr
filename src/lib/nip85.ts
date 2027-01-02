// NIP-85 Trusted Assertions and provider lists.

import {
  getEventHash,
  verifyEvent,
  type Event,
  type EventTemplate,
  type UnsignedEvent,
} from 'nostr-tools';
import type { Nip44Signer } from './giftwrap';

export const TRUSTED_ASSERTION_KINDS = {
  user: 30382,
  event: 30383,
  addressable: 30384,
  identifier: 30385,
} as const;

export const TRUSTED_ASSERTION_KIND_VALUES = Object.values(TRUSTED_ASSERTION_KINDS);
export const TRUSTED_PROVIDER_LIST_KIND = 10040;

export type TrustedSubjectType = keyof typeof TRUSTED_ASSERTION_KINDS;

export interface TrustedAssertionInput {
  subjectType: TrustedSubjectType;
  subject: string;
  values: Record<string, string | number | string[]>;
  createdAt?: number;
}

export interface ParsedTrustedAssertion {
  kind: number;
  subjectType: TrustedSubjectType;
  subject: string;
  values: Record<string, string[]>;
}

export interface TrustedProviderEntry {
  resultType: string;
  pubkey: string;
  relay: string;
}

export interface TrustedProviderList {
  public: TrustedProviderEntry[];
  private: TrustedProviderEntry[];
}

function nowSec(): number {
  return Math.floor(Math.floor(Date.now() / 1000));
}

function isProviderEntry(entry: TrustedProviderEntry): boolean {
  return /^\d{5}:[a-z0-9_]+$/i.test(entry.resultType)
    && /^[0-9a-f]{64}$/i.test(entry.pubkey)
    && /^wss?:\/\/[^\s]+$/i.test(entry.relay);
}

export function trustedAssertionAddress(kind: number, pubkey: string, subject: string): string {
  return `${kind}:${pubkey.toLowerCase()}:${subject}`;
}

export function buildTrustedAssertionTemplate(input: TrustedAssertionInput): EventTemplate {
  const kind = TRUSTED_ASSERTION_KINDS[input.subjectType];
  const subject = input.subject.trim();
  if (!subject) throw new Error('Trusted assertion subject is required');
  const tags: string[][] = [['d', subject]];
  const values = Object.entries(input.values);
  if (values.length === 0) throw new Error('At least one assertion result is required');
  for (const [name, raw] of values) {
    if (!/^[a-z][a-z0-9_]*$/i.test(name)) throw new Error(`Invalid assertion tag: ${name}`);
    if (name === 'rank') {
      const rank = typeof raw === 'number' ? raw : Number(Array.isArray(raw) ? raw[0] : raw);
      if (!Number.isFinite(rank) || rank < 0 || rank > 100) throw new Error('Rank must be between 0 and 100');
    }
    const list = Array.isArray(raw) ? raw : [String(raw)];
    for (const value of list) {
      if (String(value).trim() === '') continue;
      tags.push([name, String(value)]);
    }
  }
  return {
    kind,
    content: '',
    tags,
    created_at: input.createdAt ?? nowSec(),
  };
}

export function parseTrustedAssertion(event: {
  kind?: number;
  tags?: string[][];
  content?: string;
}): ParsedTrustedAssertion | null {
  if (!event.kind || !TRUSTED_ASSERTION_KIND_VALUES.includes(event.kind as typeof TRUSTED_ASSERTION_KIND_VALUES[number])) {
    return null;
  }
  if (!Array.isArray(event.tags)) return null;
  const subject = event.tags.find((t) => t[0] === 'd')?.[1];
  if (!subject) return null;
  const subjectType = (Object.keys(TRUSTED_ASSERTION_KINDS) as TrustedSubjectType[])
    .find((key) => TRUSTED_ASSERTION_KINDS[key] === event.kind);
  if (!subjectType) return null;
  const values: Record<string, string[]> = {};
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag[0] === 'd' || typeof tag[1] !== 'string') continue;
    if (!/^[a-z][a-z0-9_]*$/i.test(tag[0])) continue;
    if (!values[tag[0]]) values[tag[0]] = [];
    values[tag[0]].push(tag[1]);
  }
  return { kind: event.kind, subjectType, subject, values };
}

export function buildProviderListTemplate(entries: TrustedProviderEntry[]): EventTemplate {
  const tags: string[][] = [];
  for (const entry of entries) {
    if (!isProviderEntry(entry)) throw new Error('Invalid trusted provider entry');
    tags.push([entry.resultType, entry.pubkey.toLowerCase(), entry.relay]);
  }
  return { kind: TRUSTED_PROVIDER_LIST_KIND, content: '', tags, created_at: nowSec() };
}

function parseProviderTags(tags: unknown): TrustedProviderEntry[] {
  if (!Array.isArray(tags)) return [];
  const out: TrustedProviderEntry[] = [];
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length < 3) continue;
    const entry = { resultType: String(tag[0]), pubkey: String(tag[1]).toLowerCase(), relay: String(tag[2]) };
    if (isProviderEntry(entry)) out.push(entry);
  }
  return out;
}

export function parseProviderList(event: { kind?: number; tags?: string[][]; content?: string }): TrustedProviderList {
  if (event.kind !== TRUSTED_PROVIDER_LIST_KIND) return { public: [], private: [] };
  return { public: parseProviderTags(event.tags), private: [] };
}

async function signWithSigner(signer: Nip44Signer, template: EventTemplate): Promise<Event> {
  const pubkey = (await signer.getPublicKey()).toLowerCase();
  const unsigned: UnsignedEvent = { ...template, pubkey };
  const signed = await signer.signEvent({ ...unsigned, id: getEventHash(unsigned) });
  if (!verifyEvent(signed)) throw new Error('Signer returned an invalid signature');
  return signed;
}

export async function createProviderListEvent(
  signer: Nip44Signer,
  publicEntries: TrustedProviderEntry[],
  privateEntries: TrustedProviderEntry[] = [],
): Promise<Event> {
  const template = buildProviderListTemplate(publicEntries);
  const selfPubkey = await signer.getPublicKey();
  if (privateEntries.length > 0) {
    for (const entry of privateEntries) {
      if (!isProviderEntry(entry)) throw new Error('Invalid private trusted provider entry');
    }
    if (!signer.nip44?.encrypt) throw new Error('Signer does not support NIP-44 encryption');
    template.content = await signer.nip44.encrypt(
      selfPubkey,
      JSON.stringify(privateEntries.map((e) => [e.resultType, e.pubkey.toLowerCase(), e.relay])),
    );
  }
  return signWithSigner(signer, template);
}

export async function decryptProviderListEvent(event: Event, signer: Nip44Signer): Promise<TrustedProviderList> {
  if (event.kind !== TRUSTED_PROVIDER_LIST_KIND) throw new Error('Not a NIP-85 provider list');
  if (!verifyEvent(event)) throw new Error('Provider list signature is invalid');
  const publicEntries = parseProviderTags(event.tags);
  let privateEntries: TrustedProviderEntry[] = [];
  if (event.content) {
    if (!signer.nip44?.decrypt) throw new Error('Signer does not support NIP-44 decryption');
    const plain = await signer.nip44.decrypt(event.pubkey, event.content);
    let parsed: unknown;
    try {
      parsed = JSON.parse(plain);
    } catch {
      throw new Error('Provider list private content is not valid JSON');
    }
    if (Array.isArray(parsed)) {
      privateEntries = parsed
        .filter((row): row is string[] => Array.isArray(row) && row.length >= 3 && row.every((v) => typeof v === 'string'))
        .map((row) => ({ resultType: row[0], pubkey: row[1].toLowerCase(), relay: row[2] }))
        .filter(isProviderEntry);
    }
  }
  return { public: publicEntries, private: privateEntries };
}

/** Look up the preferred provider for a `kind:tag` result. */
export function findProvider(
  list: TrustedProviderList,
  kind: number,
  tag: string,
): TrustedProviderEntry | null {
  const resultType = `${kind}:${tag}`;
  return [...list.public, ...list.private].find((entry) => entry.resultType === resultType) ?? null;
}
