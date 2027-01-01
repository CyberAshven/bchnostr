// Shared outcomes and helpers for decentralized naming providers.

export type DecentralizedProvider = 'namecoin' | 'ens' | 'unstoppable' | 'handshake';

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

/** fetch with an overall timeout and optional caller abort signal. */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
