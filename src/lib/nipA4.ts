// NIP-A4 Public Messages (kind 24).

export const PUBLIC_MESSAGE_KIND = 24;

export interface PublicMessageRecipient {
  pubkey: string;
  relay?: string;
}

export interface PublicMessageInput {
  content: string;
  recipients: Array<string | PublicMessageRecipient>;
  expiration?: number;
  quotes?: Array<{ idOrAddress: string; relay?: string; pubkey?: string }>;
  imeta?: string[][];
  createdAt?: number;
}

export interface PublicMessageTemplate {
  kind: typeof PUBLIC_MESSAGE_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface ParsedPublicMessage {
  content: string;
  recipients: PublicMessageRecipient[];
  expiration?: number;
}

export function buildPublicMessageTemplate(input: PublicMessageInput): PublicMessageTemplate {
  if (!Array.isArray(input.recipients) || input.recipients.length === 0) {
    throw new Error('A NIP-A4 public message needs at least one recipient');
  }
  const tags: string[][] = [];
  const seen = new Set<string>();
  for (const raw of input.recipients) {
    const pubkey = typeof raw === 'string' ? raw : raw.pubkey;
    const relay = typeof raw === 'string' ? undefined : raw.relay;
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error('Recipient pubkey must be 64 hex characters');
    const key = pubkey.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(relay ? ['p', key, relay] : ['p', key]);
  }
  if (input.expiration !== undefined) {
    if (!Number.isFinite(input.expiration) || input.expiration <= 0) throw new Error('Invalid expiration');
    tags.push(['expiration', String(Math.floor(input.expiration))]);
  }
  for (const quote of input.quotes || []) {
    const tag = ['q', quote.idOrAddress];
    if (quote.relay) tag.push(quote.relay);
    else if (quote.pubkey) tag.push('');
    if (quote.pubkey) tag.push(quote.pubkey);
    tags.push(tag);
  }
  for (const imeta of input.imeta || []) {
    if (Array.isArray(imeta) && imeta[0] === 'imeta') tags.push(imeta);
  }
  return {
    kind: PUBLIC_MESSAGE_KIND,
    content: input.content,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parsePublicMessage(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
}): ParsedPublicMessage | null {
  if (event.kind !== PUBLIC_MESSAGE_KIND || typeof event.content !== 'string' || !Array.isArray(event.tags)) return null;
  // NIP-A4 has no threads or chat rooms; e tags must not be used.
  if (event.tags.some((t) => t[0] === 'e')) return null;
  const recipients: PublicMessageRecipient[] = [];
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag[0] !== 'p' || typeof tag[1] !== 'string') continue;
    if (!/^[0-9a-f]{64}$/i.test(tag[1])) continue;
    recipients.push({ pubkey: tag[1].toLowerCase(), ...(tag[2] ? { relay: tag[2] } : {}) });
  }
  if (recipients.length === 0) return null;
  const expRaw = event.tags.find((t) => t[0] === 'expiration')?.[1];
  const expiration = expRaw && /^\d+$/.test(expRaw) ? Number(expRaw) : undefined;
  return { content: event.content, recipients, ...(expiration !== undefined ? { expiration } : {}) };
}

export function isPublicMessageFor(event: { kind?: number; content?: string; tags?: string[][] }, pubkey: string): boolean {
  const parsed = parsePublicMessage(event);
  return !!parsed && parsed.recipients.some((r) => r.pubkey === pubkey.toLowerCase());
}
