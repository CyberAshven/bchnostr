import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { GitBranch, Plus, Search, Send, Loader2 } from 'lucide-react';
import type { Event } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrQuery, useNostrProfile } from '../hooks/useNostrQuery';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { timeAgo } from '../lib/utils';
import {
  REPO_ANNOUNCEMENT_KIND,
  buildRepoAnnouncementTemplate,
  parseRepoAnnouncement,
  type ParsedRepoAnnouncement,
} from '../lib/nip34';

interface RepoRow {
  event: Event;
  repo: ParsedRepoAnnouncement;
}

function splitLines(value: string): string[] {
  return value.split(/[\n,]+/).map((v) => v.trim()).filter(Boolean);
}

function splitTopics(value: string): string[] {
  return value.split(/[,\s]+/).map((v) => v.replace(/^#/, '').trim()).filter(Boolean);
}

function RepoCard({ row }: { row: RepoRow }) {
  const { profile } = useNostrProfile(row.repo.pubkey);
  const owner = profile?.name || row.repo.pubkey.slice(0, 10) + '…';
  return (
    <Link
      to={`/git/${row.repo.pubkey}/${encodeURIComponent(row.repo.d)}`}
      className="block rounded-2xl border border-border bg-card hover:border-primary/40 transition-colors p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-bold text-base break-words">{row.repo.name}</h2>
          <p className="text-[11px] font-mono text-primary/80 mt-0.5">{row.repo.d}</p>
        </div>
        <span className="shrink-0 inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
          <GitBranch className="w-3 h-3" /> {row.repo.clone.length} clone {row.repo.clone.length === 1 ? 'URL' : 'URLs'}
        </span>
      </div>
      {row.repo.description && (
        <p className="mt-1.5 text-sm text-muted-foreground line-clamp-2 break-words">{row.repo.description}</p>
      )}
      {row.repo.topics.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {row.repo.topics.slice(0, 6).map((topic) => (
            <span key={topic} className="text-[10px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">#{topic}</span>
          ))}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="truncate">{owner}</span>
        <span>·</span>
        <span>{timeAgo(row.event.created_at)}</span>
        {row.repo.euc && (
          <>
            <span>·</span>
            <span className="font-mono">euc {row.repo.euc.slice(0, 8)}…</span>
          </>
        )}
      </div>
    </Link>
  );
}

export default function GitPage() {
  const { user, setShowLoginDialog } = useAppContext();
  const { publish } = useNostrPublish();
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [d, setD] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [clone, setClone] = useState('');
  const [web, setWeb] = useState('');
  const [relays, setRelays] = useState('wss://relay.bchnostr.com');
  const [euc, setEuc] = useState('');
  const [topics, setTopics] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { events, loading, refetch } = useNostrQuery({
    filters: [{ kinds: [REPO_ANNOUNCEMENT_KIND], limit: 250 }],
    allRelays: true,
  });

  const rows = useMemo<RepoRow[]>(() => {
    const seen = new Set<string>();
    const out: RepoRow[] = [];
    const latest = new Map<string, RepoRow>();
    for (const event of events) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      const repo = parseRepoAnnouncement(event);
      if (!repo) continue;
      const key = `${repo.pubkey}:${repo.d}`;
      const existing = latest.get(key);
      if (!existing || event.created_at > existing.event.created_at) latest.set(key, { event, repo });
    }
    out.push(...latest.values());
    out.sort((a, b) => b.event.created_at - a.event.created_at);
    return out;
  }, [events]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      row.repo.name.toLowerCase().includes(q)
      || row.repo.d.toLowerCase().includes(q)
      || row.repo.description.toLowerCase().includes(q)
      || row.repo.topics.some((t) => t.includes(q)));
  }, [rows, search]);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) { setShowLoginDialog(true); return; }
    setError(null);
    setPublishing(true);
    try {
      const template = buildRepoAnnouncementTemplate({
        d: d.trim(),
        name: name.trim() || undefined,
        description: description.trim() || undefined,
        clone: splitLines(clone),
        web: splitLines(web),
        relays: splitLines(relays),
        euc: euc.trim() || undefined,
        topics: splitTopics(topics),
      });
      await publish(template);
      setShowForm(false);
      setD('');
      setName('');
      setDescription('');
      setClone('');
      setWeb('');
      setEuc('');
      setTopics('');
      setTimeout(() => { void refetch(); }, 500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to announce repository');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto">
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-md border-b border-border px-4 py-3">
        <div className="flex items-center gap-3">
          <GitBranch className="w-5 h-5 text-primary" />
          <h1 className="text-base font-bold">BCH Git</h1>
          <span className="text-[11px] text-muted-foreground hidden sm:inline">NIP-34 · {rows.length} repositories</span>
          <button
            type="button"
            onClick={() => {
              if (!user) { setShowLoginDialog(true); return; }
              setShowForm(v => !v);
              setError(null);
            }}
            className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
          >
            <Plus className="w-3.5 h-3.5" /> Announce repo
          </button>
        </div>
        <div className="relative mt-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search repositories…"
            className="w-full rounded-xl border border-border bg-muted/40 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
      </div>

      {showForm && (
        <form onSubmit={handlePublish} className="border-b border-border px-4 py-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="git-d">Repo id (d, kebab-case)</label>
              <input
                id="git-d"
                value={d}
                onChange={(e) => setD(e.target.value)}
                placeholder="my-project"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="git-name">Name</label>
              <input
                id="git-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My Project"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" htmlFor="git-desc">Description</label>
            <input
              id="git-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief description"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="git-clone">Clone URLs (one per line)</label>
              <textarea
                id="git-clone"
                value={clone}
                onChange={(e) => setClone(e.target.value)}
                rows={2}
                placeholder="https://git.example.com/me/repo.git"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="git-web">Web URLs (one per line)</label>
              <textarea
                id="git-web"
                value={web}
                onChange={(e) => setWeb(e.target.value)}
                rows={2}
                placeholder="https://git.example.com/me/repo"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="git-relays">Relays (one per line)</label>
              <textarea
                id="git-relays"
                value={relays}
                onChange={(e) => setRelays(e.target.value)}
                rows={2}
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="git-euc">Earliest unique commit (optional)</label>
              <input
                id="git-euc"
                value={euc}
                onChange={(e) => setEuc(e.target.value)}
                placeholder="40 or 64 hex commit id"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <label className="block text-xs font-semibold mt-2 mb-1" htmlFor="git-topics">Topics (comma separated)</label>
              <input
                id="git-topics"
                value={topics}
                onChange={(e) => setTopics(e.target.value)}
                placeholder="bch, nostr"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setShowForm(false); setError(null); }} className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground">Cancel</button>
            <button
              type="submit"
              disabled={publishing || !d.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
            >
              {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              Announce repository
            </button>
          </div>
        </form>
      )}

      {loading && rows.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-16 px-4">
          <GitBranch className="w-10 h-10 mx-auto text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">{search ? 'No matching repositories.' : 'No repositories announced yet.'}</p>
        </div>
      ) : (
        <div className="p-4 grid gap-3 sm:grid-cols-2">
          {filtered.map((row) => <RepoCard key={`${row.repo.pubkey}:${row.repo.d}`} row={row} />)}
        </div>
      )}
    </div>
  );
}
