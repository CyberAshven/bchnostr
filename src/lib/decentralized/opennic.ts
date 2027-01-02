// OpenNIC name resolution for Nostr identities over OpenNIC-aware DoH.

import { buildDnsTarget, resolveViaDoh } from './dnsTxt';
import type { DecentralizedResolveOutcome } from './types';

export const OPENNIC_TLDS = new Set([
  'bbs', 'chan', 'cup', 'dyn', 'geek', 'gopher', 'indy', 'libre', 'neo',
  'null', 'o', 'oss', 'oz', 'parody', 'pirate', 'pn', 'project', 'rsc',
  'salt', 'sex', 'tele', 'ti', 'uu', 'zig',
]);

export const OPENNIC_DOH_URLS = [
  // Live Tier2 servers that send Access-Control-Allow-Origin: * (browser CORS).
  'https://www.morbitzer.de/dns-query',
  'https://www.jabber-germany.de/dns-query',
] as const;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const LOCAL_PART = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

export interface ParsedOpenNicIdentifier {
  name: string;
  subname: string | null;
  localPart: string;
  displayName: string;
}

export function parseOpenNicIdentifier(raw: string): ParsedOpenNicIdentifier | null {
  if (typeof raw !== 'string') return null;
  const input = raw.trim().toLowerCase().replace(/^nostr:/, '').replace(/^opennic:/, '');
  if (!input) return null;
  let localPart = '_';
  let domain = input;
  if (domain.includes('@')) {
    const at = domain.lastIndexOf('@');
    const local = domain.slice(0, at);
    domain = domain.slice(at + 1);
    if (!local || !LOCAL_PART.test(local)) return null;
    localPart = local;
  }
  domain = domain.replace(/\.$/, '');
  const labels = domain.split('.');
  if (labels.length < 2) return null;
  const tld = labels[labels.length - 1] ?? '';
  if (!OPENNIC_TLDS.has(tld)) return null;
  if (!labels.every((label) => LABEL.test(label))) return null;
  const displayName = localPart !== '_' ? `${localPart}@${domain}` : domain;
  return {
    name: domain,
    subname: localPart !== '_' ? `${localPart}.${domain}` : null,
    localPart,
    displayName,
  };
}

export function looksLikeOpenNicIdentifier(input: string): boolean {
  return parseOpenNicIdentifier(input) !== null;
}

export function describeOpenNicIdentifier(input: string): string {
  return input.includes('@') ? 'OpenNIC NIP-05' : 'OpenNIC name';
}

export async function resolveOpenNic(
  identifier: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const parsed = parseOpenNicIdentifier(identifier);
  if (!parsed) {
    return { status: 'not-a-decentralized-name', identifier };
  }
  return resolveViaDoh(buildDnsTarget('opennic', parsed), OPENNIC_DOH_URLS, signal);
}
