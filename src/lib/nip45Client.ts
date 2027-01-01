// NIP-45 COUNT transport. Opens short-lived relay sockets per query so a
// refused or timed-out COUNT can never interfere with the REQ pool.

import type { Filter } from 'nostr-tools';
import { aggregateCountResponses, parseCountMessage, type AggregatedCount, type CountMessage } from './nip45';
import { isRelayAllowed } from './relayPolicy';

export interface RelayCountResult {
  url: string;
  response?: CountMessage;
  error?: string;
}

export interface CountOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Injectable constructor for tests. Defaults to the global WebSocket. */
  WebSocketImpl?: typeof WebSocket;
}

function countOnRelay(
  url: string,
  filters: Filter[],
  queryId: string,
  options: CountOptions,
): Promise<RelayCountResult> {
  return new Promise((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;
    const timeoutMs = options.timeoutMs ?? 5000;

    const finish = (result: RelayCountResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      try { ws?.close(); } catch { /* already closed */ }
      resolve(result);
    };

    const onAbort = () => finish({ url, error: 'aborted' });
    const timer = setTimeout(() => finish({ url, error: 'timeout' }), timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const Impl = options.WebSocketImpl ?? WebSocket;
      ws = new Impl(url);
      ws.onopen = () => {
        try {
          ws?.send(JSON.stringify(['COUNT', queryId, ...filters]));
        } catch {
          finish({ url, error: 'send failed' });
        }
      };
      ws.onmessage = (event: MessageEvent) => {
        try {
          const message: unknown = JSON.parse(String(event.data));
          const parsed = parseCountMessage(message);
          if (parsed && parsed.id === queryId) {
            finish({ url, response: parsed });
            return;
          }
          if (Array.isArray(message) && message[0] === 'CLOSED' && message[1] === queryId) {
            finish({ url, error: typeof message[2] === 'string' ? message[2] : 'closed' });
          }
        } catch {
          /* ignore malformed relay frames */
        }
      };
      ws.onerror = () => finish({ url, error: 'connection error' });
      ws.onclose = () => finish({ url, error: 'closed' });
    } catch (error) {
      finish({ url, error: error instanceof Error ? error.message : 'connection failed' });
    }
  });
}

export async function countEventsOnRelays(
  filters: Filter[],
  relays: string[],
  options: CountOptions = {},
): Promise<AggregatedCount & { results: RelayCountResult[] }> {
  if (filters.length === 0) {
    return { count: 0, approximate: false, sources: 0, results: [] };
  }
  const urls = [...new Set(relays.filter((url) => isRelayAllowed(url)))];
  if (urls.length === 0) {
    return { count: 0, approximate: true, sources: 0, results: [] };
  }
  const prefix = Math.random().toString(36).slice(2, 10);
  const results = await Promise.all(urls.map((url, index) =>
    countOnRelay(url, filters, `c${prefix}${index}`, options),
  ));
  const responses = results
    .map((r) => r.response)
    .filter((r): r is CountMessage => !!r);
  return { ...aggregateCountResponses(responses), results };
}
