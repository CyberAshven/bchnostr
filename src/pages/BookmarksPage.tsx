import React, { useMemo, useState } from 'react';
import { Bookmark, RefreshCw, Globe, Plus, Pencil, Trash2, ExternalLink, Loader2, X } from 'lucide-react';
import { useBookmarks } from '../hooks/useBookmarks';
import { useWebBookmarks } from '../hooks/useWebBookmarks';
import { useNostrQuery } from '../hooks/useNostrQuery';
import { useAppContext } from '../hooks/useAppContext';
import PostCard from '../components/PostCard';
import { normalizeBookmarkUri, type WebBookmark } from '../lib/nipB0';

type WebBookmarksState = ReturnType<typeof useWebBookmarks>;

function WebBookmarksTab({ state, userPubkey }: { state: WebBookmarksState; userPubkey: string }) {
  const [editing, setEditing] = useState<WebBookmark | null>(null);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [topics, setTopics] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const resetForm = () => {
    setEditing(null);
    setUrl('');
    setTitle('');
    setDescription('');
    setTopics('');
    setFormError(null);
  };

  const startEdit = (bookmark: WebBookmark) => {
    setEditing(bookmark);
    setUrl(bookmark.d.startsWith('http://') ? bookmark.d : `https://${bookmark.d}`);
    setTitle(bookmark.title ?? '');
    setDescription(bookmark.description);
    setTopics(bookmark.topics.join(', '));
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!normalizeBookmarkUri(url)) {
      setFormError('Enter an http:// or https:// web address');
      return;
    }
    const input = {
      url,
      title: title.trim() || undefined,
      description,
      topics: topics.split(',').map((topic) => topic.trim()).filter(Boolean),
    };
    const result = editing
      ? await state.updateBookmark(editing, input)
      : await state.addBookmark(input);
    if (result) resetForm();
  };

  const handleDelete = async (bookmark: WebBookmark) => {
    if (!window.confirm('Delete this web bookmark? This publishes a kind 5 deletion request to relays.')) return;
    await state.deleteBookmark(bookmark);
  };

  return (
    <div>
      <div className="p-4 border-b border-border bg-muted/20">
        <form onSubmit={(event) => { void handleSubmit(event); }} className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {editing ? 'Edit web bookmark' : 'Add web bookmark'}
            </p>
            {editing && (
              <button type="button" onClick={resetForm} className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                <X className="w-3 h-3" /> Cancel
              </button>
            )}
          </div>
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/page (http:// kept as-is)"
            spellCheck={false}
            className="w-full bg-background border border-border rounded-xl px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Title (optional)"
            maxLength={300}
            className="w-full bg-background border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Description (optional)"
            rows={2}
            maxLength={10000}
            className="w-full bg-background border border-border rounded-xl px-3 py-2 text-sm resize-y focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <input
            value={topics}
            onChange={(event) => setTopics(event.target.value)}
            placeholder="Topics / tags (comma separated, optional)"
            className="w-full bg-background border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          {(formError || state.error) && (
            <div role="alert" className="flex items-center justify-between gap-2 text-xs text-red-600 dark:text-red-400">
              <span>{formError || state.error}</span>
              {state.error && (
                <button type="button" onClick={state.clearError} className="text-muted-foreground hover:text-foreground">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
          <button
            type="submit"
            disabled={state.saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-50"
          >
            {state.saving
              ? <Loader2 className="w-4 h-4 animate-spin" />
              : editing ? <Pencil className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            {editing ? 'Save changes' : 'Add bookmark'}
          </button>
          <p className="text-[10px] text-muted-foreground">
            Stored as NIP-B0 kind 39701 by your pubkey <span className="font-mono">{userPubkey.slice(0, 12)}...</span>. Only http(s) links are accepted.
          </p>
        </form>
      </div>

      {state.loading && state.bookmarks.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <div className="w-8 h-8 border-3 border-primary/20 border-t-primary rounded-full animate-spin" />
        </div>
      ) : state.bookmarks.length === 0 ? (
        <div className="text-center py-16 px-4">
          <Globe className="w-12 h-12 text-muted-foreground/20 mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">No web bookmarks yet</p>
          <p className="text-xs text-muted-foreground mt-1">Add an http(s) link above to save it as a NIP-B0 bookmark.</p>
        </div>
      ) : (
        <div>
          {state.bookmarks.map((bookmark) => (
            <div key={bookmark.address ?? bookmark.d} className="p-4 border-b border-border">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <a
                    href={bookmark.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-semibold text-primary hover:underline break-words inline-flex items-start gap-1"
                  >
                    <span className="break-words">{bookmark.title || bookmark.d}</span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  </a>
                  <p className="text-[11px] font-mono text-muted-foreground break-all mt-0.5">{bookmark.href}</p>
                  {bookmark.description && (
                    <p className="text-xs text-foreground/90 whitespace-pre-wrap break-words mt-1.5">{bookmark.description}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5 mt-2">
                    {bookmark.topics.map((topic) => (
                      <span key={topic} className="px-1.5 py-0.5 rounded bg-muted text-[10px] text-muted-foreground">#{topic}</span>
                    ))}
                    {bookmark.publishedAt !== undefined && (
                      <span className="text-[10px] text-muted-foreground">
                        Published {new Date(bookmark.publishedAt * 1000).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => startEdit(bookmark)}
                    title="Edit web bookmark"
                    className="p-1.5 rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => { void handleDelete(bookmark); }}
                    title="Delete web bookmark"
                    className="p-1.5 rounded-lg text-muted-foreground hover:text-red-500 hover:bg-red-500/10 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function BookmarksPage() {
  const { user } = useAppContext();
  const { bookmarks, loading: bookmarksLoading, refetch } = useBookmarks();
  const webBookmarks = useWebBookmarks(user?.pubkey);
  const [tab, setTab] = useState<'posts' | 'web'>('posts');

  // Fetch all bookmarked events
  const { events, loading: eventsLoading } = useNostrQuery({
    filters: bookmarks.length > 0 ? [{ ids: bookmarks, limit: bookmarks.length }] : [],
    enabled: bookmarks.length > 0,
    allRelays: true,
  });

  // Retain the last non-empty events list so the Posts tab does not flash empty
  // while a background refetch temporarily resolves with no events.
  const [retainedEvents, setRetainedEvents] = useState(events);
  if (events.length > 0 && events !== retainedEvents) {
    setRetainedEvents(events);
  }
  const stableEvents = events.length > 0 ? events : retainedEvents;

  const loading = tab === 'web' ? webBookmarks.loading : bookmarksLoading || eventsLoading;

  // Sort events to match bookmark order (newest bookmarks first)
  // Filter to only events that are still in the bookmark list
  const sortedEvents = useMemo(() => {
    const bookmarkSet = new Set(bookmarks);
    return [...stableEvents]
      .filter(e => bookmarkSet.has(e.id))
      .sort((a, b) => {
        const aIdx = bookmarks.indexOf(a.id);
        const bIdx = bookmarks.indexOf(b.id);
        // Later in the array = newer bookmark = show first
        return bIdx - aIdx;
      });
  }, [stableEvents, bookmarks]);

  const subtitle = tab === 'posts'
    ? (bookmarks.length > 0 ? `${bookmarks.length} saved post${bookmarks.length !== 1 ? 's' : ''}` : 'Save posts to read later')
    : (webBookmarks.bookmarks.length > 0
      ? `${webBookmarks.bookmarks.length} web bookmark${webBookmarks.bookmarks.length !== 1 ? 's' : ''}`
      : 'Save web links with NIP-B0');

  return (
    <div>
      <div className="sticky top-0 lg:top-0 z-10 bg-background/80 backdrop-blur-md border-b border-border px-4 py-3">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold flex items-center gap-2">
            <Bookmark className="w-5 h-5 text-primary" /> Bookmarks
          </h1>
          <button
            onClick={() => {
              if (tab === 'web') webBookmarks.refetch();
              else refetch();
            }}
            disabled={loading}
            className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
            title="Refresh bookmarks"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>
        <div className="flex items-center gap-1 mt-2">
          <button
            type="button"
            onClick={() => setTab('posts')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              tab === 'posts' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5" /> Posts
            {bookmarks.length > 0 && <span className="text-[10px] opacity-70">{bookmarks.length}</span>}
          </button>
          <button
            type="button"
            onClick={() => setTab('web')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              tab === 'web' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            <Globe className="w-3.5 h-3.5" /> Web
            {webBookmarks.bookmarks.length > 0 && <span className="text-[10px] opacity-70">{webBookmarks.bookmarks.length}</span>}
          </button>
        </div>
      </div>

      {!user ? (
        <div className="text-center py-16">
          <Bookmark className="w-12 h-12 text-muted-foreground/20 mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">Log in to see your bookmarks</p>
        </div>
      ) : tab === 'web' ? (
        <WebBookmarksTab state={webBookmarks} userPubkey={user.pubkey} />
      ) : loading && sortedEvents.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <div className="w-8 h-8 border-3 border-primary/20 border-t-primary rounded-full animate-spin" />
        </div>
      ) : sortedEvents.length === 0 ? (
        <div className="text-center py-16">
          <Bookmark className="w-12 h-12 text-muted-foreground/20 mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">No bookmarks yet</p>
          <p className="text-xs text-muted-foreground mt-1">
            Tap the bookmark icon on any post to save it here
          </p>
        </div>
      ) : (
        <div>
          {sortedEvents.map(event => (
            <PostCard key={event.id} event={event} />
          ))}
        </div>
      )}
    </div>
  );
}
