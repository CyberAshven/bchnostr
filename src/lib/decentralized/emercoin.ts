// Emercoin NVS / DNS name resolution (.emc and related NVS TLDs).

import { buildDnsTarget, resolveViaDoh } from './dnsTxt';
import type { DecentralizedResolveOutcome } from './types';

export const EMERCOIN_TLDS = new Set(['emc', 'coin', 'bazar', 'lib', 'ness']);

// EmerDNS zones (.emc, .coin, .lib, .bazar) are served by OpenNIC Tier2
// resolvers; these live DoH endpoints resolve emercoin.emc / example.emc.
export const EMERCOIN_DOH_URLS = [
  'https://www.morbitzer.de/dns-query',
] as const;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const LOCAL_PART = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

export interface ParsedEmercoinIdentifier {
  name: string;
  subname: string | null;
  localPart: string;
  displayName: string;
}

export function parseEmercoinIdentifier(raw: string): ParsedEmercoinIdentifier | null {
  if (typeof raw !== 'string') return null;
  let input = raw.trim().toLowerCase().replace(/^nostr:/, '');
  let explicit = false;
  if (input.startsWith('emc:') || input.startsWith('emercoin:')) {
    input = input.replace(/^(emc|emercoin):/, '');
    explicit = true;
  }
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
  if (!labels.every((label) => LABEL.test(label))) return null;
  const tld = labels[labels.length - 1] ?? '';
  if (!explicit && !EMERCOIN_TLDS.has(tld)) return null;
  const displayName = localPart !== '_' ? `${localPart}@${domain}` : domain;
  return {
    name: domain,
    subname: localPart !== '_' ? `${localPart}.${domain}` : null,
    localPart,
    displayName,
  };
}

export function looksLikeEmercoinIdentifier(input: string): boolean {
  return parseEmercoinIdentifier(input) !== null;
}

export function describeEmercoinIdentifier(input: string): string {
  return input.includes('@') ? 'Emercoin NIP-05' : 'Emercoin name';
}

export async function resolveEmercoin(
  identifier: string,
  signal?: AbortSignal,
): Promise<DecentralizedResolveOutcome> {
  const parsed = parseEmercoinIdentifier(identifier);
  if (!parsed) {
    return { status: 'not-a-decentralized-name', identifier };
  }
  return resolveViaDoh(buildDnsTarget('emercoin', parsed), EMERCOIN_DOH_URLS, signal);
}
