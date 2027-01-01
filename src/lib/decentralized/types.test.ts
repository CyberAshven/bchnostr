import { afterEach, describe, it, expect, vi } from 'vitest';
import { fetchLimited } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchLimited', () => {
  it('enforces the response byte cap while streaming', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8));
        controller.enqueue(new Uint8Array(8));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body,
    }) as unknown as Response));
    await expect(fetchLimited('https://example.test', {}, 1000, 10)).rejects.toMatchObject({
      code: 'TOO_LARGE',
    });
  });

  it('rejects on caller abort even when the server stalls', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    })));
    const controller = new AbortController();
    const pending = fetchLimited('https://example.test', {}, 5000, 1024, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('rejects when the deadline expires', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    })));
    await expect(fetchLimited('https://example.test', {}, 10, 1024)).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });
});
