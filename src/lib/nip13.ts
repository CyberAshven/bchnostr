// NIP-13 Proof of Work.
//
// Difficulty is the number of leading zero bits in the NIP-01 event id.
// A `nonce` tag carries the counter and the committed target difficulty.
// The browser miner runs in a Web Worker with a hard timeout so the UI stays
// responsive and an unmet target never produces an invalid event.

import { getEventHash, type Event, type UnsignedEvent } from 'nostr-tools';

export const MAX_BROWSER_POW_DIFFICULTY = 16;
export const DEFAULT_POW_TIMEOUT_MS = 2000;

export interface NonceTagInfo {
  nonce: number;
  targetDifficulty?: number;
}

export interface PowCheck {
  valid: boolean;
  actualDifficulty: number;
  targetDifficulty?: number;
  reason?: string;
}

export interface MinePowOptions {
  signal?: AbortSignal;
  refreshTimestamp?: boolean;
  yieldEvery?: number;
  /** Stop after this many milliseconds (default 2 s). No partial event is returned. */
  timeoutMs?: number;
  /** Progress callback with hashes tried and elapsed ms. */
  onProgress?: (hashes: number, elapsedMs: number) => void;
  /** Allow main-thread fallback when Worker is unavailable (tests/node). */
  allowMainThreadFallback?: boolean;
}

/** Count leading zero bits in a hex string (NIP-13 reference algorithm). */
export function countLeadingZeroBits(hex: string): number {
  let count = 0;
  for (let i = 0; i < hex.length; i++) {
    const nibble = parseInt(hex[i], 16);
    if (!Number.isFinite(nibble)) break;
    if (nibble === 0) {
      count += 4;
    } else {
      count += Math.clz32(nibble) - 28;
      break;
    }
  }
  return count;
}

/** Difficulty of an event id, or 0 when the id is missing or not hex. */
export function getEventPow(event: Pick<Event, 'id'> | null | undefined): number {
  if (!event || typeof event.id !== 'string' || !/^[0-9a-f]{64}$/i.test(event.id)) return 0;
  return countLeadingZeroBits(event.id);
}

export function readNonceTag(tags: readonly string[][] | undefined): NonceTagInfo | null {
  if (!Array.isArray(tags)) return null;
  const tag = tags.find((t) => Array.isArray(t) && t[0] === 'nonce');
  if (!tag || tag.length < 2) return null;
  if (!/^\d+$/.test(tag[1] ?? '')) return null;
  const nonce = Number(tag[1]);
  if (!Number.isSafeInteger(nonce)) return null;
  let targetDifficulty: number | undefined;
  if (tag.length >= 3 && tag[2] !== undefined) {
    if (!/^\d+$/.test(tag[2])) return null;
    const parsed = Number(tag[2]);
    if (!Number.isSafeInteger(parsed) || parsed > 256) return null;
    targetDifficulty = parsed;
  }
  return { nonce, targetDifficulty };
}

/**
 * Validate an event's NIP-13 commitment.
 * If the nonce tag commits to a target, the actual difficulty must meet it.
 */
export function checkEventPow(
  event: Pick<Event, 'id' | 'tags'>,
  minDifficulty = 0,
): PowCheck {
  const nonce = readNonceTag(event.tags);
  const actualDifficulty = getEventPow(event);
  if (!nonce) {
    return {
      valid: minDifficulty <= 0,
      actualDifficulty,
      reason: minDifficulty > 0 ? 'missing or invalid nonce tag' : undefined,
    };
  }
  if (minDifficulty < 0 || !Number.isFinite(minDifficulty)) {
    return { valid: false, actualDifficulty, targetDifficulty: nonce.targetDifficulty, reason: 'invalid required difficulty' };
  }
  if (nonce.targetDifficulty === undefined) {
    return {
      valid: false,
      actualDifficulty,
      reason: 'nonce tag is missing the committed target difficulty',
    };
  }
  const needed = Math.max(minDifficulty, nonce.targetDifficulty);
  if (actualDifficulty < needed) {
    return {
      valid: false,
      actualDifficulty,
      targetDifficulty: nonce.targetDifficulty,
      reason: `difficulty ${actualDifficulty} is below required ${needed}`,
    };
  }
  return { valid: true, actualDifficulty, targetDifficulty: nonce.targetDifficulty };
}

export function isPowValid(event: Pick<Event, 'id' | 'tags'>, minDifficulty = 0): boolean {
  return checkEventPow(event, minDifficulty).valid;
}

function hasWorkerSupport(): boolean {
  return typeof Worker !== 'undefined' && typeof URL !== 'undefined';
}

function mineInWorker(
  unsigned: UnsignedEvent,
  difficulty: number,
  options: MinePowOptions,
  start: number,
): Promise<UnsignedEvent & { id: string }> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./powWorker.ts', import.meta.url), { type: 'module' });
    } catch (error) {
      reject(error instanceof Error ? error : new Error('Could not start PoW worker'));
      return;
    }
    let settled = false;
    const timeoutMs = options.timeoutMs ?? DEFAULT_POW_TIMEOUT_MS;
    const cleanup = () => {
      try { worker.terminate(); } catch { /* already gone */ }
      options.signal?.removeEventListener('abort', onAbort);
    };
    const finish = (result?: UnsignedEvent & { id: string }, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (error) reject(error);
      else if (result) resolve(result);
    };
    const onAbort = () => finish(undefined, new Error('Proof of work mining was cancelled'));
    const timer = setTimeout(() => {
      finish(undefined, new Error(
        `Proof of work timed out after ${timeoutMs} ms trying ${difficulty} bits. Try a lower difficulty or retry.`,
      ));
    }, timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; nonce?: number; unsigned?: UnsignedEvent & { id: string } };
      if (data.type === 'done' && data.unsigned) {
        const elapsed = Date.now() - start;
        options.onProgress?.(data.nonce ?? 0, elapsed);
        finish(data.unsigned);
      } else if (data.type === 'progress' && typeof data.nonce === 'number') {
        options.onProgress?.(data.nonce, Date.now() - start);
      }
    };
    worker.onerror = () => finish(undefined, new Error('PoW worker failed'));
    worker.postMessage({ unsigned, difficulty, refreshTimestamp: options.refreshTimestamp !== false });
  });
}

/**
 * Find a nonce meeting `difficulty` and return the unsigned event with its id.
 * Uses a Web Worker when available. The input is not mutated. On timeout or
 * abort it throws and returns no event, so callers never sign a weak nonce.
 */
export async function mineEventPow(
  unsigned: UnsignedEvent,
  difficulty: number,
  options: MinePowOptions = {},
): Promise<UnsignedEvent & { id: string }> {
  if (!Number.isInteger(difficulty) || difficulty < 0 || difficulty > 256) {
    throw new Error('Proof of work difficulty must be an integer from 0 to 256');
  }
  const start = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_POW_TIMEOUT_MS;
  const refreshTimestamp = options.refreshTimestamp !== false;
  const baseTags = unsigned.tags.filter((t) => t[0] !== 'nonce');

  if (difficulty === 0) {
    const candidate: UnsignedEvent = {
      ...unsigned,
      tags: [...baseTags, ['nonce', '0', '0']],
    };
    return { ...candidate, id: getEventHash(candidate) };
  }

  if (hasWorkerSupport() && options.allowMainThreadFallback !== false) {
    try {
      return await mineInWorker(unsigned, difficulty, options, start);
    } catch (error) {
      // In Node/jsdom tests there is no real Worker. In a browser a worker
      // failure is explicit and should not silently block the main thread.
      const message = error instanceof Error ? error.message : '';
      if (!/Worker|worker/.test(message)) throw error;
      if (typeof window !== 'undefined' && typeof window.Worker === 'function') throw error;
      if (options.signal?.aborted) {
        throw new Error('Proof of work mining was cancelled', { cause: error });
      }
    }
  } else if (hasWorkerSupport()) {
    return mineInWorker(unsigned, difficulty, options, start);
  }

  const yieldEvery = Math.max(1, Math.floor(options.yieldEvery ?? 500));
  let created_at = unsigned.created_at;
  let nonce = 0;
  while (true) {
    if (options.signal?.aborted) {
      throw new Error('Proof of work mining was cancelled');
    }
    const elapsed = Date.now() - start;
    if (elapsed > timeoutMs) {
      throw new Error(
        `Proof of work timed out after ${timeoutMs} ms trying ${difficulty} bits. Try a lower difficulty or retry.`,
      );
    }
    nonce += 1;
    if (refreshTimestamp) {
      const now = Math.floor(Date.now() / 1000);
      if (now > created_at) {
        created_at = now;
        nonce = 1;
      }
    }
    const candidate: UnsignedEvent = {
      ...unsigned,
      created_at,
      tags: [...baseTags, ['nonce', String(nonce), String(difficulty)]],
    };
    const id = getEventHash(candidate);
    if (countLeadingZeroBits(id) >= difficulty) {
      options.onProgress?.(nonce, Date.now() - start);
      return { ...candidate, id };
    }
    if (nonce % yieldEvery === 0) {
      options.onProgress?.(nonce, Date.now() - start);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
}
