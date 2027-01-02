import { useCallback, useMemo, useState } from 'react';
import { useNostrPublish } from './useNostrPublish';
import { useNostrQuery } from './useNostrQuery';
import {
  WEB_BOOKMARK_DELETE_KIND,
  WEB_BOOKMARK_KIND,
  buildWebBookmarkDeleteTemplate,
  buildWebBookmarkTemplate,
  parseWebBookmark,
  webBookmarkAddress,
  type WebBookmark,
} from '../lib/nipB0';

export interface WebBookmarkInput {
  url: string;
  title?: string;
  description?: string;
  topics?: string[];
}

function bookmarksFromEvents(
  events: readonly { kind: number; created_at: number; tags: string[][]; content: string; pubkey: string; id: string; sig: string }[],
  pubkey: string,
): WebBookmark[] {
  const byAddress = new Map<string, WebBookmark>();
  for (const event of events) {
    if (event.pubkey.toLowerCase() !== pubkey) continue;
    const parsed = parseWebBookmark(event);
    if (!parsed) continue;
    // Key by the exact raw d coordinate so raw variants do not collide.
    const address = parsed.address
      ?? webBookmarkAddress(pubkey, parsed.rawD, { raw: true })
      ?? `${WEB_BOOKMARK_KIND}:${pubkey}:${parsed.rawD}`;
    const existing = byAddress.get(address);
    if (existing && existing.createdAt > parsed.createdAt) continue;
    if (existing && existing.createdAt === parsed.createdAt && (existing.id ?? '') >= (parsed.id ?? '')) continue;
    byAddress.set(address, {
      ...parsed,
      address,
      author: pubkey,
    });
  }
  return [...byAddress.values()];
}

export function useWebBookmarks(pubkey?: string | null) {
  const normalizedPubkey = pubkey && /^[0-9a-f]{64}$/i.test(pubkey) ? pubkey.toLowerCase() : null;
  const { publish } = useNostrPublish();
  const [optimistic, setOptimistic] = useState<Record<string, WebBookmark>>({});
  const [optimisticDeleted, setOptimisticDeleted] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bookmarkQuery = useNostrQuery({
    filters: normalizedPubkey
      ? [{ kinds: [WEB_BOOKMARK_KIND], authors: [normalizedPubkey], limit: 200 }]
      : [],
    enabled: Boolean(normalizedPubkey),
  });

  const deletionQuery = useNostrQuery({
    filters: normalizedPubkey
      ? [{ kinds: [WEB_BOOKMARK_DELETE_KIND], authors: [normalizedPubkey], limit: 300 }]
      : [],
    enabled: Boolean(normalizedPubkey),
  });

  const bookmarks = useMemo(() => {
    if (!normalizedPubkey) return [];
    const merged = new Map<string, WebBookmark>();
    for (const bookmark of bookmarksFromEvents(bookmarkQuery.events, normalizedPubkey)) {
      const address = bookmark.address
        ?? webBookmarkAddress(normalizedPubkey, bookmark.rawD, { raw: true })
        ?? `${WEB_BOOKMARK_KIND}:${normalizedPubkey}:${bookmark.rawD}`;
      merged.set(address, bookmark);
    }
    for (const [address, bookmark] of Object.entries(optimistic)) {
      if (bookmark.author !== normalizedPubkey) continue;
      const existing = merged.get(address);
      if (existing && existing.createdAt > bookmark.createdAt) continue;
      merged.set(address, bookmark);
    }

    const deletedAt = new Map<string, number>();
    for (const event of deletionQuery.events) {
      if (event.pubkey.toLowerCase() !== normalizedPubkey) continue;
      for (const tag of event.tags) {
        if (tag[0] !== 'a' || typeof tag[1] !== 'string') continue;
        if (!tag[1].startsWith(`${WEB_BOOKMARK_KIND}:${normalizedPubkey}:`)) continue;
        const previous = deletedAt.get(tag[1]) ?? -1;
        if (event.created_at > previous) deletedAt.set(tag[1], event.created_at);
      }
    }
    for (const [address, deletedTimestamp] of Object.entries(optimisticDeleted)) {
      const previous = deletedAt.get(address) ?? -1;
      if (deletedTimestamp > previous) deletedAt.set(address, deletedTimestamp);
    }

    return [...merged.entries()]
      .filter(([address, bookmark]) => {
        const deleted = deletedAt.get(address);
        if (deleted === undefined) return true;
        return bookmark.createdAt > deleted;
      })
      .map(([, bookmark]) => bookmark)
      .sort((a, b) => (b.publishedAt ?? b.createdAt) - (a.publishedAt ?? a.createdAt)
        || b.createdAt - a.createdAt
        || b.d.localeCompare(a.d));
  }, [normalizedPubkey, bookmarkQuery.events, deletionQuery.events, optimistic, optimisticDeleted]);

  const loading = Boolean(normalizedPubkey) && (bookmarkQuery.loading || deletionQuery.loading);

  const refetch = useCallback(() => {
    bookmarkQuery.refetch();
    deletionQuery.refetch();
  }, [bookmarkQuery, deletionQuery]);

  const addBookmark = useCallback(async (input: WebBookmarkInput): Promise<WebBookmark | null> => {
    if (!normalizedPubkey) {
      setError('Log in to add web bookmarks');
      return null;
    }
    let template;
    try {
      template = buildWebBookmarkTemplate({
        url: input.url,
        title: input.title,
        description: input.description,
        topics: input.topics,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid bookmark');
      return null;
    }
    setSaving(true);
    setError(null);
    try {
      const signed = await publish({
        kind: template.kind,
        content: template.content,
        tags: template.tags,
        created_at: template.created_at,
      });
      const parsed = parseWebBookmark(signed);
      if (!parsed) {
        setError('Relay stored the bookmark but it could not be parsed');
        return null;
      }
      const address = parsed.address
        ?? webBookmarkAddress(normalizedPubkey, parsed.rawD, { raw: true })
        ?? `${WEB_BOOKMARK_KIND}:${normalizedPubkey}:${parsed.rawD}`;
      const stored: WebBookmark = { ...parsed, author: normalizedPubkey, address };
      setOptimistic((prev) => ({ ...prev, [address]: stored }));
      setOptimisticDeleted((prev) => {
        if (!(address in prev)) return prev;
        const next = { ...prev };
        delete next[address];
        return next;
      });
      bookmarkQuery.refetch();
      return stored;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish web bookmark');
      return null;
    } finally {
      setSaving(false);
    }
  }, [normalizedPubkey, publish, bookmarkQuery]);

  const updateBookmark = useCallback(async (
    bookmark: WebBookmark,
    input: WebBookmarkInput,
  ): Promise<WebBookmark | null> => {
    if (!normalizedPubkey) {
      setError('Log in to edit web bookmarks');
      return null;
    }
    const oldAddress = bookmark.address
      ?? webBookmarkAddress(normalizedPubkey, bookmark.rawD, { raw: true })
      ?? bookmark.rawD;
    const createdAt = Math.max(Math.floor(Date.now() / 1000), bookmark.createdAt + 1);
    let template;
    try {
      template = buildWebBookmarkTemplate({
        url: input.url,
        title: input.title,
        description: input.description,
        topics: input.topics,
        publishedAt: bookmark.publishedAt ?? bookmark.createdAt,
        createdAt,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid bookmark');
      return null;
    }
    setSaving(true);
    setError(null);
    try {
      const signed = await publish({
        kind: template.kind,
        content: template.content,
        tags: template.tags,
        created_at: template.created_at,
      });
      const parsed = parseWebBookmark(signed);
      if (!parsed) {
        setError('Relay stored the bookmark but it could not be parsed');
        return null;
      }
      const newAddress = parsed.address
        ?? webBookmarkAddress(normalizedPubkey, parsed.rawD, { raw: true })
        ?? `${WEB_BOOKMARK_KIND}:${normalizedPubkey}:${parsed.rawD}`;
      const stored: WebBookmark = { ...parsed, author: normalizedPubkey, address: newAddress };

      if (newAddress !== oldAddress) {
        const removeTemplate = buildWebBookmarkDeleteTemplate({
          pubkey: normalizedPubkey,
          dOrUrl: bookmark.rawD,
          raw: true,
          createdAt: Math.max(template.created_at, bookmark.createdAt + 1),
        });
        await publish({
          kind: removeTemplate.kind,
          content: removeTemplate.content,
          tags: removeTemplate.tags,
          created_at: removeTemplate.created_at,
        });
        setOptimisticDeleted((prev) => ({ ...prev, [oldAddress]: removeTemplate.created_at }));
        setOptimistic((prev) => {
          if (!(oldAddress in prev)) return prev;
          const next = { ...prev };
          delete next[oldAddress];
          return next;
        });
      }
      setOptimistic((prev) => ({ ...prev, [newAddress]: stored }));
      setOptimisticDeleted((prev) => {
        if (!(newAddress in prev)) return prev;
        const next = { ...prev };
        delete next[newAddress];
        return next;
      });
      bookmarkQuery.refetch();
      deletionQuery.refetch();
      return stored;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish web bookmark edit');
      return null;
    } finally {
      setSaving(false);
    }
  }, [normalizedPubkey, publish, bookmarkQuery, deletionQuery]);

  const deleteBookmark = useCallback(async (bookmark: WebBookmark): Promise<boolean> => {
    if (!normalizedPubkey) {
      setError('Log in to delete web bookmarks');
      return false;
    }
    let template;
    try {
      template = buildWebBookmarkDeleteTemplate({
        pubkey: normalizedPubkey,
        dOrUrl: bookmark.rawD,
        raw: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid bookmark deletion');
      return false;
    }
    const address = bookmark.address
      ?? webBookmarkAddress(normalizedPubkey, bookmark.rawD, { raw: true })
      ?? bookmark.rawD;
    setSaving(true);
    setError(null);
    try {
      await publish({
        kind: template.kind,
        content: template.content,
        tags: template.tags,
        created_at: template.created_at,
      });
      setOptimisticDeleted((prev) => ({ ...prev, [address]: template.created_at }));
      setOptimistic((prev) => {
        if (!(address in prev)) return prev;
        const next = { ...prev };
        delete next[address];
        return next;
      });
      deletionQuery.refetch();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish bookmark deletion');
      return false;
    } finally {
      setSaving(false);
    }
  }, [normalizedPubkey, publish, deletionQuery]);

  const clearError = useCallback(() => setError(null), []);

  return {
    bookmarks,
    loading,
    saving,
    error,
    addBookmark,
    updateBookmark,
    deleteBookmark,
    refetch,
    clearError,
  };
}
