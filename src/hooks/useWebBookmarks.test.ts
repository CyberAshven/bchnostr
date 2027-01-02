import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { WEB_BOOKMARK_DELETE_KIND, WEB_BOOKMARK_KIND } from '../lib/nipB0';

const PUBKEY = '2729620da105979b22acfdfe9585274a78c282869b493abfa4120d3af2061298';

const { mockQuery, mockPublish } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockPublish: vi.fn(),
}));

vi.mock('./useNostrQuery', () => ({ useNostrQuery: mockQuery }));
vi.mock('./useNostrPublish', () => ({ useNostrPublish: () => ({ publish: mockPublish }) }));

import { useWebBookmarks } from './useWebBookmarks';

let idCounter = 0;

beforeEach(() => {
  idCounter = 0;
  mockPublish.mockReset();
  mockPublish.mockImplementation(async (input: {
    kind: number; content: string; tags: string[][]; created_at: number;
  }) => ({
    ...input,
    pubkey: PUBKEY,
    id: String(++idCounter).padStart(64, '0'),
    sig: 'f'.repeat(128),
  }));
  mockQuery.mockReset();
  mockQuery.mockImplementation((options: { filters: Array<{ kinds?: number[] }> }) => {
    const kinds = options.filters?.[0]?.kinds ?? [];
    if (kinds.includes(WEB_BOOKMARK_DELETE_KIND)) {
      return { events: [], loading: false, refetch: vi.fn() };
    }
    return { events: [], loading: false, refetch: vi.fn() };
  });
});

describe('useWebBookmarks', () => {
  it('queries only by the current author and publishes kind 39701 additions', async () => {
    const { result } = renderHook(() => useWebBookmarks(PUBKEY));
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      filters: [{ kinds: [WEB_BOOKMARK_KIND], authors: [PUBKEY], limit: 200 }],
      enabled: true,
    }));
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      filters: [{ kinds: [WEB_BOOKMARK_DELETE_KIND], authors: [PUBKEY], '#k': ['39701'], limit: 200 }],
      enabled: true,
    }));

    let added: unknown = null;
    await act(async () => {
      added = await result.current.addBookmark({
        url: 'https://alice.blog/post',
        title: 'Alice',
        description: 'A post',
        topics: ['nostr'],
      });
    });
    expect(added).toMatchObject({ d: 'alice.blog/post', href: 'https://alice.blog/post', title: 'Alice' });
    expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({
      kind: WEB_BOOKMARK_KIND,
      content: 'A post',
      tags: [
        ['d', 'alice.blog/post'],
        ['published_at', expect.stringMatching(/^\d+$/)],
        ['title', 'Alice'],
        ['t', 'nostr'],
      ],
    }));
    expect(result.current.bookmarks).toHaveLength(1);
    expect(result.current.bookmarks[0]).toMatchObject({
      d: 'alice.blog/post',
      href: 'https://alice.blog/post',
      title: 'Alice',
      address: `39701:${PUBKEY}:alice.blog/post`,
    });
  });

  it('edits preserve published_at and delete publishes kind 5 by coordinate', async () => {
    const { result } = renderHook(() => useWebBookmarks(PUBKEY));
    let added: Awaited<ReturnType<typeof result.current.addBookmark>> = null;
    await act(async () => {
      added = await result.current.addBookmark({ url: 'https://alice.blog/post', title: 'Old' });
    });
    expect(added).not.toBeNull();
    const originalPublishedAt = added!.publishedAt;
    expect(originalPublishedAt).toBeGreaterThan(0);

    await act(async () => {
      await result.current.updateBookmark(added!, { url: 'https://alice.blog/post', title: 'New', description: 'edited' });
    });
    const editCall = mockPublish.mock.calls.at(-1)?.[0] as { tags: string[][] };
    expect(editCall.tags).toContainEqual(['title', 'New']);
    expect(editCall.tags).toContainEqual(['published_at', String(originalPublishedAt)]);
    expect(result.current.bookmarks[0]).toMatchObject({ title: 'New', description: 'edited', publishedAt: originalPublishedAt });

    await act(async () => {
      const ok = await result.current.deleteBookmark(result.current.bookmarks[0]);
      expect(ok).toBe(true);
    });
    const deleteCall = mockPublish.mock.calls.at(-1)?.[0] as { kind: number; tags: string[][] };
    expect(deleteCall.kind).toBe(WEB_BOOKMARK_DELETE_KIND);
    expect(deleteCall.tags).toEqual([
      ['a', `39701:${PUBKEY}:alice.blog/post`],
      ['k', '39701'],
    ]);
    expect(result.current.bookmarks).toHaveLength(0);
  });

  it('rejects non-http(s) URLs without publishing', async () => {
    const { result } = renderHook(() => useWebBookmarks(PUBKEY));
    await act(async () => {
      const added = await result.current.addBookmark({ url: 'javascript:alert(1)' });
      expect(added).toBeNull();
    });
    expect(mockPublish).not.toHaveBeenCalled();
    expect(result.current.error).toMatch(/http/i);
  });
});
