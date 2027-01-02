// NIP-69 Peer-to-peer order events (kind 38383).

export const P2P_ORDER_KIND = 38383;

export type P2POrderType = 'buy' | 'sell';
export type P2POrderStatus = 'pending' | 'canceled' | 'in-progress' | 'success' | 'expired';

export interface P2POrder {
  orderId: string;
  type: P2POrderType;
  fiatCurrency: string;
  status: P2POrderStatus;
  amountSats: number;
  fiatMin: number;
  fiatMax?: number;
  paymentMethods: string[];
  premiumPct?: number;
  source?: string;
  rating?: Record<string, unknown>;
  network?: string;
  layer?: string;
  makerName?: string;
  geohash?: string;
  bond?: number;
  expiresAt?: number;
  expiration?: number;
  platform?: string;
  createdAt?: number;
}

export interface P2POrderTemplate {
  kind: typeof P2P_ORDER_KIND;
  content: '';
  tags: string[][];
  created_at: number;
}

const ORDER_TYPES: readonly P2POrderType[] = ['buy', 'sell'];
const ORDER_STATUSES: readonly P2POrderStatus[] = ['pending', 'canceled', 'in-progress', 'success', 'expired'];

function isNonNegativeInt(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && Number.isInteger(value);
}

export function buildP2POrderTemplate(order: P2POrder): P2POrderTemplate {
  if (!order.orderId.trim()) throw new Error('Order id is required');
  if (!ORDER_TYPES.includes(order.type)) throw new Error('Order type must be buy or sell');
  if (!ORDER_STATUSES.includes(order.status)) throw new Error('Invalid order status');
  const currency = order.fiatCurrency.trim().toUpperCase();
  if (!/^[A-Z]{3,10}$/.test(currency)) throw new Error('Fiat currency must be an ISO 4217 code');
  if (!isNonNegativeInt(order.amountSats)) throw new Error('Amount must be a non-negative integer in sats');
  if (!isNonNegativeInt(order.fiatMin)) throw new Error('Fiat amount must be a non-negative integer');
  if (order.fiatMax !== undefined && (!isNonNegativeInt(order.fiatMax) || order.fiatMax < order.fiatMin)) {
    throw new Error('Fiat max must be >= fiat min');
  }
  if (order.paymentMethods.length === 0) throw new Error('At least one payment method is required');

  const tags: string[][] = [
    ['d', order.orderId.trim()],
    ['k', order.type],
    ['f', currency],
    ['s', order.status],
    ['amt', String(order.amountSats)],
    ['fa', String(order.fiatMin)],
  ];
  if (order.fiatMax !== undefined && order.fiatMax !== order.fiatMin) tags.push(['fa', String(order.fiatMax)]);
  tags.push(['pm', order.paymentMethods.map((pm) => pm.trim()).filter(Boolean).join(', ')]);
  if (order.premiumPct !== undefined && Number.isFinite(order.premiumPct)) tags.push(['premium', String(order.premiumPct)]);
  if (order.source?.trim()) tags.push(['source', order.source.trim()]);
  if (order.rating) tags.push(['rating', JSON.stringify(order.rating)]);
  tags.push(['network', order.network || 'mainnet']);
  tags.push(['layer', order.layer || 'onchain']);
  if (order.makerName?.trim()) tags.push(['name', order.makerName.trim()]);
  if (order.geohash?.trim()) tags.push(['g', order.geohash.trim()]);
  if (order.bond !== undefined && Number.isFinite(order.bond)) tags.push(['bond', String(order.bond)]);
  if (order.expiresAt !== undefined) tags.push(['expires_at', String(order.expiresAt)]);
  if (order.expiration !== undefined) tags.push(['expiration', String(order.expiration)]);
  tags.push(['y', order.platform || 'BCHNostr']);
  tags.push(['z', 'order']);

  return {
    kind: P2P_ORDER_KIND,
    content: '',
    tags,
    created_at: order.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

function tagValue(tags: string[][], name: string): string | undefined {
  return tags.find((t) => t[0] === name)?.[1];
}

export function parseP2POrder(event: {
  kind?: number;
  tags?: string[][];
  content?: string;
  created_at?: number;
  pubkey?: string;
}): P2POrder | null {
  if (event.kind !== P2P_ORDER_KIND || !Array.isArray(event.tags)) return null;
  const tags = event.tags;
  const orderId = tagValue(tags, 'd');
  const type = tagValue(tags, 'k');
  const status = tagValue(tags, 's');
  const fiat = tagValue(tags, 'f');
  const amountRaw = tagValue(tags, 'amt');
  const fiatRaw = tagValue(tags, 'fa');
  const pm = tagValue(tags, 'pm');
  if (!orderId || !fiat || !amountRaw || !fiatRaw || !pm) return null;
  if (type !== 'buy' && type !== 'sell') return null;
  if (!ORDER_STATUSES.includes(status as P2POrderStatus)) return null;
  const amountSats = Number(amountRaw);
  const fiatMin = Number(fiatRaw);
  if (!isNonNegativeInt(amountSats) || !isNonNegativeInt(fiatMin)) return null;
  const faTags = tags.filter((t) => t[0] === 'fa' && t[1]).map((t) => Number(t[1]));
  const fiatMax = faTags.length > 1 ? faTags[faTags.length - 1] : undefined;
  if (fiatMax !== undefined && (!isNonNegativeInt(fiatMax) || fiatMax < fiatMin)) return null;

  let rating: Record<string, unknown> | undefined;
  const ratingRaw = tagValue(tags, 'rating');
  if (ratingRaw) {
    try {
      const parsed: unknown = JSON.parse(ratingRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) rating = parsed as Record<string, unknown>;
    } catch {
      rating = undefined;
    }
  }
  const numberTag = (name: string): number | undefined => {
    const raw = tagValue(tags, name);
    if (!raw) return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    orderId,
    type,
    fiatCurrency: fiat.toUpperCase(),
    status: status as P2POrderStatus,
    amountSats,
    fiatMin,
    ...(fiatMax !== undefined ? { fiatMax } : {}),
    paymentMethods: pm.split(',').map((p) => p.trim()).filter(Boolean),
    ...(numberTag('premium') !== undefined ? { premiumPct: numberTag('premium') } : {}),
    ...(tagValue(tags, 'source') ? { source: tagValue(tags, 'source') } : {}),
    ...(rating ? { rating } : {}),
    ...(tagValue(tags, 'network') ? { network: tagValue(tags, 'network') } : {}),
    ...(tagValue(tags, 'layer') ? { layer: tagValue(tags, 'layer') } : {}),
    ...(tagValue(tags, 'name') ? { makerName: tagValue(tags, 'name') } : {}),
    ...(tagValue(tags, 'g') ? { geohash: tagValue(tags, 'g') } : {}),
    ...(numberTag('bond') !== undefined ? { bond: numberTag('bond') } : {}),
    ...(numberTag('expires_at') !== undefined ? { expiresAt: numberTag('expires_at') } : {}),
    ...(numberTag('expiration') !== undefined ? { expiration: numberTag('expiration') } : {}),
    ...(tagValue(tags, 'y') ? { platform: tagValue(tags, 'y') } : {}),
  };
}
