// NIP-48 Bridged events (proxy tag).

import { safeUrl } from './podcast';

export const PROXY_TAG = 'proxy';

export type BridgeProtocolKind = 'activitypub' | 'atproto' | 'rss' | 'web' | 'unknown';

export interface BridgedSource {
  id: string;
  protocol: string;
  kind: BridgeProtocolKind;
  protocolLabel: string;
  label: string;
  url: string | null;
  host?: string;
}

const KNOWN_PROTOCOLS: Record<string, { kind: Exclude<BridgeProtocolKind, 'unknown'>; label: string }> = {
  activitypub: { kind: 'activitypub', label: 'ActivityPub' },
  atproto: { kind: 'atproto', label: 'AT Protocol' },
  rss: { kind: 'rss', label: 'RSS' },
  web: { kind: 'web', label: 'Web' },
};

const PROTOCOL_RE = /^[a-z0-9._-]{1,32}$/;
const AT_POST_RE = /^at:\/\/([A-Za-z0-9._:%-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9]+)$/;

function hostnameOf(url: string | null): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Turn a proxy tag id + protocol into a safe display source. Only http(s)
 * links are exposed as URLs; an unknown protocol still gets a sanitized label.
 */
export function bridgedSource(id: string, protocol: string): BridgedSource | null {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  const cleanProtocol = typeof protocol === 'string' ? protocol.trim().toLowerCase() : '';
  if (!cleanId || cleanId.length > 2048 || !PROTOCOL_RE.test(cleanProtocol)) return null;

  const known = KNOWN_PROTOCOLS[cleanProtocol];
  const kind: BridgeProtocolKind = known?.kind ?? 'unknown';
  const protocolLabel = known?.label
    ?? `${cleanProtocol.charAt(0).toUpperCase()}${cleanProtocol.slice(1)}`;

  let url: string | null;
  if (kind === 'atproto') {
    const match = AT_POST_RE.exec(cleanId);
    if (match) {
      url = safeUrl(`https://bsky.app/profile/${match[1]}/post/${match[2]}`) || null;
    } else {
      url = safeUrl(cleanId) || null;
    }
  } else {
    url = safeUrl(cleanId) || null;
  }

  const host = hostnameOf(url);
  return {
    id: cleanId,
    protocol: cleanProtocol,
    kind,
    protocolLabel,
    label: protocolLabel,
    url,
    ...(host ? { host } : {}),
  };
}

export function buildProxyTag(id: string, protocol: string): string[] {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  const cleanProtocol = typeof protocol === 'string' ? protocol.trim().toLowerCase() : '';
  if (!cleanId || cleanId.length > 2048) throw new Error('Invalid proxy id');
  if (!PROTOCOL_RE.test(cleanProtocol)) throw new Error('Invalid proxy protocol');
  return [PROXY_TAG, cleanId, cleanProtocol];
}

export function parseProxyTags(tags: readonly (readonly string[])[] | undefined): BridgedSource[] {
  if (!Array.isArray(tags)) return [];
  const sources: BridgedSource[] = [];
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length < 3 || tag[0] !== PROXY_TAG) continue;
    const id = typeof tag[1] === 'string' ? tag[1] : '';
    const protocol = typeof tag[2] === 'string' ? tag[2] : '';
    const source = bridgedSource(id, protocol);
    if (source) sources.push(source);
  }
  return sources;
}

/** Parse the first valid NIP-48 proxy tag, or null when the event is native. */
export function parseProxyTag(tags: readonly (readonly string[])[] | undefined): BridgedSource | null {
  return parseProxyTags(tags)[0] ?? null;
}
