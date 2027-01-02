import React, { useMemo, useState } from 'react';
import { Magnet, Plus, RefreshCw, Send, Loader2, MessageCircle } from 'lucide-react';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useNostrQuery } from '../hooks/useNostrQuery';
import TorrentCard from '../components/TorrentCard';
import {
  TORRENT_COMMENT_KIND,
  TORRENT_KIND,
  buildTorrentCommentTemplate,
  buildTorrentTemplate,
  parseTorrentEvent,
  type TorrentFileEntry,
} from '../lib/nip35';

function parseFiles(text: string): TorrentFileEntry[] {
  const files: TorrentFileEntry[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [name, sizeRaw] = trimmed.split('|');
    const cleanName = name?.trim();
    if (!cleanName) continue;
    const size = sizeRaw !== undefined && sizeRaw.trim() !== '' ? Number(sizeRaw.trim()) : undefined;
    files.push({ name: cleanName, ...(size !== undefined && Number.isFinite(size) ? { size } : {}) });
  }
  return files;
}

export default function TorrentsPage() {
  const { user } = useAppContext();
  const { publish } = useNostrPublish();
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [infoHash, setInfoHash] = useState('');
  const [description, setDescription] = useState('');
  const [filesText, setFilesText] = useState('');
  const [trackersText, setTrackersText] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [externalIdsText, setExternalIdsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');

  const { events, loading, refetch } = useNostrQuery({
    filters: [{ kinds: [TORRENT_KIND], limit: 100 }],
    allRelays: true,
  });
  const torrents = useMemo(
    () => [...events].sort((a, b) => b.created_at - a.created_at),
    [events],
  );
  const selected = torrents.find((event) => event.id === selectedId) || null;
  const { events: commentEvents } = useNostrQuery({
    filters: selected ? [{ kinds: [TORRENT_COMMENT_KIND], '#e': [selected.id], limit: 100 }] : [],
    enabled: Boolean(selected),
    allRelays: true,
  });
  const comments = useMemo(
    () => [...commentEvents].sort((a, b) => a.created_at - b.created_at),
    [commentEvents],
  );

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const template = buildTorrentTemplate({
        title,
        infoHash,
        description,
        files: parseFiles(filesText),
        trackers: trackersText.split('\n').map((line) => line.trim()).filter(Boolean),
        tags: tagsText.split(',').map((line) => line.trim()).filter(Boolean),
        externalIds: externalIdsText.split('\n').map((line) => line.trim()).filter(Boolean),
      });
      await publish(template);
      setTitle('');
      setInfoHash('');
      setDescription('');
      setFilesText('');
      setTrackersText('');
      setTagsText('');
      setExternalIdsText('');
      setShowForm(false);
      refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish torrent');
    } finally {
      setSaving(false);
    }
  };

  const handleComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selected) return;
    setError(null);
    try {
      const template = buildTorrentCommentTemplate({
        content: commentText,
        torrentId: selected.id,
        torrentAuthor: selected.pubkey,
      });
      await publish(template);
      setCommentText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish comment');
    }
  };

  return (
    <div>
      <div className="sticky top-0 z-10 border-b border-border bg-background/80 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <h1 className="flex items-center gap-2 text-lg font-bold">
            <Magnet className="h-5 w-5 text-primary" /> Torrents
          </h1>
          <span className="text-[10px] text-muted-foreground">NIP-35</span>
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => refetch()}
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Refresh torrents"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setShowForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
            >
              <Plus className="h-3.5 w-3.5" /> New torrent
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-3xl space-y-4 p-4">
        {showForm && (
          <form onSubmit={handlePublish} className="space-y-3 rounded-2xl border border-border bg-card p-4">
            <p className="text-sm font-semibold">Publish a torrent index (kind 2003)</p>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title"
              required
              className="w-full rounded-lg bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <input
              value={infoHash}
              onChange={(e) => setInfoHash(e.target.value)}
              placeholder="BitTorrent info hash (40 or 64 hex)"
              required
              className="w-full rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Description"
              rows={3}
              className="w-full rounded-lg bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <textarea
              value={filesText}
              onChange={(e) => setFilesText(e.target.value)}
              placeholder="Files, one per line: path/file.mp4|size-in-bytes"
              rows={3}
              className="w-full rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <textarea
              value={trackersText}
              onChange={(e) => setTrackersText(e.target.value)}
              placeholder="Trackers, one URL per line (udp://, http://, https://)"
              rows={2}
              className="w-full rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="Tags, comma separated (movie, 4k)"
                className="w-full rounded-lg bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <input
                value={externalIdsText}
                onChange={(e) => setExternalIdsText(e.target.value)}
                placeholder="External ids, one per line (imdb:tt123)"
                className="w-full rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            {error && <p className="text-xs text-red-500">{error}</p>}
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              Publish torrent
            </button>
          </form>
        )}

        {torrents.length === 0 ? (
          <div className="py-16 text-center text-sm text-muted-foreground">
            {loading ? 'Loading torrents...' : 'No torrents yet. Publish the first kind 2003 index.'}
          </div>
        ) : (
          <div className="space-y-3">
            {torrents.map((event) => {
              const parsed = parseTorrentEvent(event);
              return (
                <article key={event.id} className="rounded-2xl border border-border bg-card p-4">
                  <TorrentCard event={event} />
                  {parsed && (
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedId(selectedId === event.id ? null : event.id)}
                        className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                      >
                        <MessageCircle className="h-3 w-3" />
                        {selectedId === event.id ? 'Hide comments' : 'Comments'}
                      </button>
                      <span className="text-[10px] text-muted-foreground font-mono">{event.pubkey.slice(0, 10)}…</span>
                    </div>
                  )}
                  {selectedId === event.id && selected && (
                    <div className="mt-3 space-y-3 border-t border-border pt-3">
                      <div className="space-y-2">
                        {comments.length === 0 && <p className="text-xs text-muted-foreground">No comments yet.</p>}
                        {comments.map((comment) => (
                          <div key={comment.id} className="rounded-lg bg-muted/40 p-2 text-xs">
                            <p className="whitespace-pre-wrap break-words">{comment.content}</p>
                            <p className="mt-1 text-[10px] text-muted-foreground font-mono">{comment.pubkey.slice(0, 12)}…</p>
                          </div>
                        ))}
                      </div>
                      {user ? (
                        <form onSubmit={handleComment} className="flex gap-2">
                          <input
                            value={commentText}
                            onChange={(e) => setCommentText(e.target.value)}
                            placeholder="Write a kind 2004 comment..."
                            className="flex-1 rounded-lg bg-muted px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                          />
                          <button
                            type="submit"
                            disabled={!commentText.trim()}
                            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                          >
                            Comment
                          </button>
                        </form>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">Log in to comment.</p>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
