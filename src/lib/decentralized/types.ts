// Shared outcomes and helpers for decentralized naming providers.

export type DecentralizedProvider =
  | 'namecoin'
  | 'ens'
  | 'unstoppable'
  | 'handshake'
  | 'opennic'
  | 'emercoin'
  | 'sns';

export interface ProviderMeta {
  provider: DecentralizedProvider;
  providerLabel: string;
}

export interface ResolvedIdentity extends ProviderMeta {
  pubkey: string;
  relays: string[];
  name: string;
  localPart: string;
  displayName?: string;
}

export type DecentralizedResolveOutcome =
  | ({ status: 'success' } & ResolvedIdentity & {
    txid?: string;
    height?: number;
    expiresIn?: number;
  })
  | ({ status: 'not-a-decentralized-name'; identifier: string })
  | ({ status: 'name-not-found'; name: string } & ProviderMeta)
  | ({ status: 'name-expired'; name: string } & ProviderMeta)
  | ({ status: 'no-nostr-field'; name: string; localPart?: string } & ProviderMeta)
  | ({ status: 'malformed-record'; name: string; message: string } & ProviderMeta)
  | ({ status: 'servers-unreachable'; message: string } & ProviderMeta)
  | ({ status: 'timeout' } & ProviderMeta)
  | ({ status: 'network-error'; message: string } & ProviderMeta);

export const PROVIDER_LABELS: Record<DecentralizedProvider, string> = {
  namecoin: 'Namecoin',
  ens: 'ENS',
  unstoppable: 'Unstoppable Domains',
  handshake: 'Handshake',
  opennic: 'OpenNIC',
  emercoin: 'Emercoin',
  sns: 'Solana Name Service',
};

export function providerMeta(provider: DecentralizedProvider): ProviderMeta {
  return { provider, providerLabel: PROVIDER_LABELS[provider] };
}

export type CodedError = Error & { code: string };

export function codedError(code: string, message: string): CodedError {
  const err = new Error(message) as CodedError;
  err.code = code;
  return err;
}

export function errorCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

export interface LimitedResponse {
  ok: boolean;
  status: number;
  bytes: Uint8Array;
}

/**
 * fetch with a deadline covering both headers and the response body, a caller
 * abort signal and a hard response size cap.
 */
export async function fetchLimited(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<LimitedResponse> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (timedOut) throw codedError('TIMEOUT', 'request timeout');
      if (signal?.aborted) throw codedError('ABORTED', 'aborted');
      if (err instanceof Error && err.name === 'AbortError') throw codedError('TIMEOUT', 'request timeout');
      throw codedError('NETWORK', err instanceof Error ? err.message : 'fetch failed');
    }
    if (!response.ok) {
      return { ok: false, status: response.status, bytes: new Uint8Array() };
    }
    const contentLength = Number(response.headers.get('content-length') || '0');
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw codedError('TOO_LARGE', 'response too large');
    }
    let bytes: Uint8Array;
    try {
      if (response.body) {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.length;
          if (total > maxBytes) {
            try { void reader.cancel(); } catch { /* ignore */ }
            throw codedError('TOO_LARGE', 'response too large');
          }
          chunks.push(value);
        }
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
      } else {
        const buffer = new Uint8Array(await response.arrayBuffer());
        if (buffer.length > maxBytes) throw codedError('TOO_LARGE', 'response too large');
        bytes = buffer;
      }
    } catch (err) {
      if (errorCode(err) === 'TOO_LARGE') throw err;
      if (timedOut) throw codedError('TIMEOUT', 'request timeout');
      if (signal?.aborted) throw codedError('ABORTED', 'aborted');
      if (err instanceof Error && err.name === 'AbortError') throw codedError('TIMEOUT', 'request timeout');
      throw codedError('NETWORK', err instanceof Error ? err.message : 'response read failed');
    }
    return { ok: true, status: response.status, bytes };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
