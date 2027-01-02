// NIP-77 Negentropy sync helpers.

import type { Filter } from 'nostr-tools';
import { Negentropy, NegentropyStorageVector } from './negentropy';
import { isRelayAllowed } from './relayPolicy';

export interface NegentropyEventRef {
  id: string;
  created_at: number;
}

export interface NegentropySyncOptions {
  frameSizeLimit?: number;
  timeoutMs?: number;
  WebSocketImpl?: typeof WebSocket;
}

export interface NegentropySyncResult {
  have: string[];
  need: string[];
  reason?: string;
}

export function buildNegentropyStorage(events: NegentropyEventRef[]): NegentropyStorageVector {
  const storage = new NegentropyStorageVector();
  const seen = new Set<string>();
  for (const event of events) {
    if (!/^[0-9a-f]{64}$/i.test(event.id)) throw new Error('Negentropy event id must be 32-byte hex');
    if (!Number.isFinite(event.created_at)) throw new Error('Negentropy event timestamp is invalid');
    const id = event.id.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    storage.insert(Math.floor(event.created_at), id);
  }
  storage.seal();
  return storage;
}

/** Run an in-memory reconciliation between two event sets (useful for tests and caching). */
export function reconcileEventSets(
  localEvents: NegentropyEventRef[],
  remoteEvents: NegentropyEventRef[],
): NegentropySyncResult {
  const localNeg = new Negentropy(buildNegentropyStorage(localEvents));
  const remoteNeg = new Negentropy(buildNegentropyStorage(remoteEvents));
  const have = new Set<string>();
  const need = new Set<string>();
  let message: string | null = localNeg.initiate();
  while (message) {
    // The responder's callbacks are from the remote side's point of view, so
    // "remote has" means the local client needs it and vice versa.
    const reply: string | null = remoteNeg.reconcile(
      message,
      (id) => need.add(id),
      (id) => have.add(id),
    );
    if (!reply) break;
    message = localNeg.reconcile(reply, (id) => have.add(id), (id) => need.add(id));
  }
  return { have: [...have], need: [...need] };
}

/** Sync one relay's matching event set using NEG-OPEN/NEG-MSG/NEG-CLOSE. */
export function negentropySyncRelay(
  relayUrl: string,
  localEvents: NegentropyEventRef[],
  filter: Filter,
  options: NegentropySyncOptions = {},
): Promise<NegentropySyncResult> {
  return new Promise((resolve) => {
    if (!isRelayAllowed(relayUrl)) {
      resolve({ have: [], need: [], reason: 'blocked relay' });
      return;
    }
    const have: string[] = [];
    const need: string[] = [];
    let settled = false;
    let ws: WebSocket | null = null;
    const timeoutMs = options.timeoutMs ?? 10000;
    const subId = `neg${Math.random().toString(36).slice(2, 10)}`;
    const finish = (reason?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ws) {
        try { ws.send(JSON.stringify(['NEG-CLOSE', subId])); } catch { /* socket closed */ }
        try { ws.close(); } catch { /* already closed */ }
      }
      resolve({ have: [...new Set(have)], need: [...new Set(need)], ...(reason ? { reason } : {}) });
    };
    const timer = setTimeout(() => finish('timeout'), timeoutMs);
    try {
      const Impl = options.WebSocketImpl ?? WebSocket;
      ws = new Impl(relayUrl);
      const neg = new Negentropy(buildNegentropyStorage(localEvents), options.frameSizeLimit ?? 60000);
      ws.onopen = () => {
        try {
          ws?.send(JSON.stringify(['NEG-OPEN', subId, filter, neg.initiate()]));
        } catch {
          finish('send failed');
        }
      };
      ws.onmessage = (event: MessageEvent) => {
        try {
          const message: unknown = JSON.parse(String(event.data));
          if (!Array.isArray(message)) return;
          if (message[0] === 'NEG-MSG' && message[1] === subId && typeof message[2] === 'string') {
            const response = neg.reconcile(message[2], (id) => have.push(id), (id) => need.push(id));
            if (response) ws?.send(JSON.stringify(['NEG-MSG', subId, response]));
            else finish();
          } else if (message[0] === 'NEG-ERR' && message[1] === subId) {
            finish(typeof message[2] === 'string' ? message[2] : 'relay error');
          } else if (message[0] === 'NEG-CLOSE' && message[1] === subId) {
            finish(typeof message[2] === 'string' ? message[2] : 'closed');
          }
        } catch {
          finish('malformed message');
        }
      };
      ws.onerror = () => finish('connection error');
      ws.onclose = () => finish('closed');
    } catch (error) {
      finish(error instanceof Error ? error.message : 'connection failed');
    }
  });
}
