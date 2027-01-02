import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquarePlus, Plus, Send, Loader2 } from 'lucide-react';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrQuery, useNostrProfile } from '../hooks/useNostrQuery';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { timeAgo } from '../lib/utils';
import {
  FORUM_THREAD_KIND,
  FORUM_MAX_CONTENT,
  FORUM_MAX_TITLE,
  COMMENT_KIND,
  buildForumThreadTemplate,
  parseForumThread,
  type ParsedForumThread,
} from '../lib/nip22';
import type { Event } from 'nostr-tools';

interface ThreadRow {
  event: Event;
  parsed: ParsedForumThread;
}

function ForumThreadCard({ row, replyCount }: { row: ThreadRow; replyCount: number }) {
  const { profile } = useNostrProfile(row.event.pubkey);
  const name = profile?.name || row.event.pubkey.slice(0, 10) + '…';
  const preview = row.parsed.content.length > 220 ? row.parsed.content.slice(0, 220) + '…' : row.parsed.content;
  return (
    <Link
      to={`/note/${row.event.id}`}
      className="block rounded-2xl border border-border bg-card hover:border-primary/40 transition-colors p-4"
    >
      <div className="flex items-start gap-3">
        {profile?.picture ? (
          <img src={profile.picture} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" loading="lazy" />
        ) : (
          <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0 text-xs font-bold text-primary/60">
            {name[0]?.toUpperCase() || '?'}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="font-bold text-base leading-snug break-words">{row.parsed.title}</h2>
          <p className="mt-1 text-sm text-muted-foreground line-clamp-3 whitespace-pre-wrap break-words">{preview}</p>
          <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <span className="truncate">{name}</span>
            <span>·</span>
            <span>{timeAgo(row.event.created_at)}</span>
            <span className="ml-auto inline-flex items-center gap-1">
              <MessageSquarePlus className="w-3.5 h-3.5" />
              {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
            </span>
          </div>
        </div>
      </div>
    </Link>
  );
}

export default function ForumsPage() {
  const { user, setShowLoginDialog } = useAppContext();
  const { publish } = useNostrPublish();
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { events, loading, refetch } = useNostrQuery({
    filters: [{ kinds: [FORUM_THREAD_KIND], limit: 150 }],
    allRelays: true,
  });

  const rows = useMemo<ThreadRow[]>(() => {
    const seen = new Set<string>();
    const out: ThreadRow[] = [];
    for (const event of events) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      const parsed = parseForumThread(event);
      if (parsed) out.push({ event, parsed });
    }
    out.sort((a, b) => b.event.created_at - a.event.created_at);
    return out;
  }, [events]);

  const threadIds = useMemo(() => rows.map((row) => row.event.id), [rows]);
  const { events: replyEvents } = useNostrQuery({
    filters: threadIds.length > 0 ? [{ kinds: [COMMENT_KIND], '#E': threadIds, limit: 1000 }] : [],
    enabled: threadIds.length > 0,
    allRelays: true,
  });

  const replyCounts = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const event of replyEvents) {
      const root = event.tags.find((t) => t[0] === 'E')?.[1] || event.tags.find((t) => t[0] === 'e')?.[1];
      if (!root) continue;
      const set = map.get(root) || new Set<string>();
      set.add(event.id);
      map.set(root, set);
    }
    return map;
  }, [replyEvents]);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) { setShowLoginDialog(true); return; }
    setError(null);
    setPublishing(true);
    try {
      const template = buildForumThreadTemplate({ title, content });
      await publish(template);
      setTitle('');
      setContent('');
      setShowForm(false);
      setTimeout(() => { void refetch(); }, 500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish thread');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto">
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-md border-b border-border px-4 py-3 flex items-center gap-3">
        <MessageSquarePlus className="w-5 h-5 text-primary" />
        <h1 className="text-base font-bold">Forums</h1>
        <button
          type="button"
          onClick={() => {
            if (!user) { setShowLoginDialog(true); return; }
            setShowForm(v => !v);
          }}
          className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" /> New thread
        </button>
      </div>

      {showForm && (
        <form onSubmit={handlePublish} className="border-b border-border px-4 py-4 space-y-3">
          <div>
            <label className="block text-xs font-semibold mb-1" htmlFor="forum-title">Title</label>
            <input
              id="forum-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={FORUM_MAX_TITLE}
              placeholder="What should this thread be called?"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <p className="text-[10px] text-muted-foreground mt-1">{title.length}/{FORUM_MAX_TITLE}</p>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" htmlFor="forum-content">Content</label>
            <textarea
              id="forum-content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={FORUM_MAX_CONTENT}
              rows={5}
              placeholder="Start the discussion…"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex items-center gap-2 justify-end">
            <button
              type="button"
              onClick={() => { setShowForm(false); setError(null); }}
              className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={publishing || !title.trim() || !content.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
            >
              {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              Publish thread
            </button>
          </div>
        </form>
      )}

      {loading && rows.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      ) : rows.length === 0 ? (
        <div className="text-center py-16 px-4">
          <MessageSquarePlus className="w-10 h-10 mx-auto text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">No forum threads yet.</p>
          <p className="text-xs text-muted-foreground/70 mt-1">Start the first NIP-7D discussion.</p>
        </div>
      ) : (
        <div className="p-4 space-y-3">
          {rows.map((row) => (
            <ForumThreadCard key={row.event.id} row={row} replyCount={replyCounts.get(row.event.id)?.size || 0} />
          ))}
        </div>
      )}
    </div>
  );
}
