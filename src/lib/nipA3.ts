// NIP-A3 payto payment targets (kind 10133).

export const PAYTO_LIST_KIND = 10133;

export interface PaymentTarget {
  type: string;
  address: string;
}

export interface PaytoListTemplate {
  kind: typeof PAYTO_LIST_KIND;
  content: '';
  tags: string[][];
  created_at: number;
}

const KNOWN_SCHEMES = new Set([
  'bitcoin', 'bitcoincash', 'lightning', 'ethereum', 'litecoin', 'monero',
  'nano', 'solana', 'tron', 'zcash', 'paypal', 'venmo', 'cashme', 'revolut',
  'scruple', 'bip352', 'bip353',
]);

function isAddressSafe(value: string): boolean {
  return value.length > 0 && value.length <= 1000 && !/[\s<>"'`]/.test(value);
}

export function buildPaytoTag(type: string, address: string): string[] | null {
  const cleanType = type.trim().toLowerCase();
  const cleanAddress = address.trim();
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(cleanType)) return null;
  if (!isAddressSafe(cleanAddress)) return null;
  return ['payto', cleanType, cleanAddress];
}

export function buildPaytoListTemplate(
  targets: PaymentTarget[],
  createdAt = Math.floor(Date.now() / 1000),
): PaytoListTemplate {
  const tags: string[][] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const tag = buildPaytoTag(target.type, target.address);
    if (!tag) throw new Error(`Invalid payto target: ${target.type}`);
    const key = `${tag[1]}:${tag[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return { kind: PAYTO_LIST_KIND, content: '', tags, created_at: createdAt };
}

export function parsePaytoTags(tags: readonly string[][] | undefined): PaymentTarget[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: PaymentTarget[] = [];
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag[0] !== 'payto' || typeof tag[1] !== 'string' || typeof tag[2] !== 'string') continue;
    const built = buildPaytoTag(tag[1], tag[2]);
    if (!built) continue;
    const key = `${built[1]}:${built[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: built[1], address: built[2] });
  }
  return out;
}

export function paytoUri(target: PaymentTarget): string {
  const built = buildPaytoTag(target.type, target.address);
  if (!built) throw new Error('Invalid payment target');
  const [, type, address] = built;
  if (KNOWN_SCHEMES.has(type)) {
    const scheme = `${type}:`;
    return address.toLowerCase().startsWith(scheme) ? address : `${scheme}${address}`;
  }
  return `payto://${type}/${encodeURIComponent(address)}`;
}
