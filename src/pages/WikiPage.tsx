import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Plus, Search, Send, Loader2, ArrowRightLeft } from 'lucide-react';
import type { Event } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrQuery, useNostrProfile } from '../hooks/useNostrQuery';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { timeAgo } from '../lib/utils';
import {
  WIKI_ARTICLE_KIND,
  WIKI_REDIRECT_KIND,
  WIKI_MAX_CONTENT,
  WIKI_MAX_SUMMARY,
  WIKI_MAX_TITLE,
  buildWikiArticleTemplate,
  buildWikiRedirectTemplate,
  normalizeWikiDTag,
  parseWikiArticle,
  parseWikiRedirect,
  type ParsedWikiArticle,
  type ParsedWikiRedirect,
} from '../lib/nip54';

interface ArticleRow {
  event: Event;
  parsed: ParsedWikiArticle;
}

interface GroupedArticle {
  d: string;
  best: ArticleRow;
  versions: number;
  score: number;
}

function WikiCard({ group }: { group: GroupedArticle }) {
  const { profile } = useNostrProfile(group.best.event.pubkey);
  const title = group.best.parsed.title;
  const author = profile?.name || group.best.event.pubkey.slice(0, 10) + '…';
  return (
    <Link
      to={`/wiki/${encodeURIComponent(group.d)}`}
      className="block rounded-2xl border border-border bg-card hover:border-primary/40 transition-colors p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-bold text-base break-words">{title}</h2>
          <p className="text-[11px] font-mono text-primary/80 mt-0.5">/{group.d}</p>
        </div>
        {group.score > 0 && (
          <span className="shrink-0 text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            +{group.score}
          </span>
        )}
      </div>
      {group.best.parsed.summary && (
        <p className="mt-1.5 text-sm text-muted-foreground line-clamp-2 break-words">{group.best.parsed.summary}</p>
      )}
      <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
        <span className="truncate">{author}</span>
        <span>·</span>
        <span>{timeAgo(group.best.event.created_at)}</span>
        {group.versions > 1 && (
          <>
            <span>·</span>
            <span>{group.versions} versions</span>
          </>
        )}
      </div>
    </Link>
  );
}

export default function WikiPage() {
  const { user, setShowLoginDialog } = useAppContext();
  const { publish } = useNostrPublish();
  const [search, setSearch] = useState('');
  const [formMode, setFormMode] = useState<'article' | 'redirect' | null>(null);
  const [title, setTitle] = useState('');
  const [dInput, setDInput] = useState('');
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [redirectD, setRedirectD] = useState('');
  const [targetKey, setTargetKey] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { events: articleEvents, loading, refetch } = useNostrQuery({
    filters: [{ kinds: [WIKI_ARTICLE_KIND], limit: 500 }],
    allRelays: true,
  });
  const { events: redirectEvents, refetch: refetchRedirects } = useNostrQuery({
    filters: [{ kinds: [WIKI_REDIRECT_KIND], limit: 500 }],
    allRelays: true,
  });

  const articleRows = useMemo<ArticleRow[]>(() => {
    const seen = new Set<string>();
    const out: ArticleRow[] = [];
    for (const event of articleEvents) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      const parsed = parseWikiArticle(event);
      if (parsed) out.push({ event, parsed });
    }
    return out;
  }, [articleEvents]);

  const articleIds = useMemo(() => articleRows.map((row) => row.event.id), [articleRows]);
  const { events: reactionEvents } = useNostrQuery({
    filters: articleIds.length > 0 ? [{ kinds: [7], '#e': articleIds, limit: 1000 }] : [],
    enabled: articleIds.length > 0,
    allRelays: true,
  });

  const reactionScores = useMemo(() => {
    const map = new Map<string, number>();
    for (const event of reactionEvents) {
      if (event.kind !== 7 || event.content.trim() !== '+') continue;
      for (const tag of event.tags) {
        if (tag[0] === 'e' && tag[1]) map.set(tag[1], (map.get(tag[1]) || 0) + 1);
      }
    }
    return map;
  }, [reactionEvents]);

  const grouped = useMemo<GroupedArticle[]>(() => {
    const byD = new Map<string, { best: ArticleRow; score: number; versions: number }>();
    for (const row of articleRows) {
      const d = row.parsed.d;
      const score = reactionScores.get(row.event.id) || 0;
      const existing = byD.get(d);
      if (!existing) {
        byD.set(d, { best: row, score, versions: 1 });
        continue;
      }
      existing.versions += 1;
      const existingScore = reactionScores.get(existing.best.event.id) || 0;
      if (score > existingScore || (score === existingScore && row.event.created_at > existing.best.event.created_at)) {
        existing.best = row;
        existing.score = score;
      }
    }
    return [...byD.entries()]
      .map(([d, value]) => ({ d, ...value }))
      .sort((a, b) => b.score - a.score || b.best.event.created_at - a.best.event.created_at);
  }, [articleRows, reactionScores]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return grouped;
    return grouped.filter((group) =>
      group.d.includes(q)
      || group.best.parsed.title.toLowerCase().includes(q)
      || group.best.parsed.summary.toLowerCase().includes(q));
  }, [grouped, search]);

  const redirects = useMemo<ParsedWikiRedirect[]>(() => {
    const out: ParsedWikiRedirect[] = [];
    for (const event of redirectEvents) {
      const parsed = parseWikiRedirect(event);
      if (parsed) out.push(parsed);
    }
    return out;
  }, [redirectEvents]);

  const normalizedD = normalizeWikiDTag(dInput || title);

  const resetForms = () => {
    setFormMode(null);
    setTitle('');
    setDInput('');
    setSummary('');
    setContent('');
    setRedirectD('');
    setTargetKey('');
    setError(null);
  };

  const handlePublishArticle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) { setShowLoginDialog(true); return; }
    setError(null);
    setPublishing(true);
    try {
      const d = normalizeWikiDTag(dInput || title);
      const template = buildWikiArticleTemplate({
        d,
        title: title.trim() || d,
        summary: summary.trim() || undefined,
        content,
      });
      await publish(template);
      resetForms();
      setTimeout(() => { void refetch(); }, 500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish article');
    } finally {
      setPublishing(false);
    }
  };

  const handlePublishRedirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) { setShowLoginDialog(true); return; }
    setError(null);
    const target = grouped.find((g) => g.d === targetKey)?.best;
    if (!target) {
      setError('Choose a target article');
      return;
    }
    setPublishing(true);
    try {
      const template = buildWikiRedirectTemplate({
        d: redirectD,
        target: { pubkey: target.event.pubkey, d: target.parsed.d },
      });
      await publish(template);
      resetForms();
      setTimeout(() => { void refetchRedirects(); }, 500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish redirect');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto">
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-md border-b border-border px-4 py-3">
        <div className="flex items-center gap-3">
          <BookOpen className="w-5 h-5 text-primary" />
          <h1 className="text-base font-bold">BCH Wiki</h1>
          <span className="text-[11px] text-muted-foreground hidden sm:inline">NIP-54 · {grouped.length} articles · {redirects.length} redirects</span>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (!user) { setShowLoginDialog(true); return; }
                setFormMode(formMode === 'article' ? null : 'article');
                setError(null);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
            >
              <Plus className="w-3.5 h-3.5" /> Article
            </button>
            <button
              type="button"
              onClick={() => {
                if (!user) { setShowLoginDialog(true); return; }
                setFormMode(formMode === 'redirect' ? null : 'redirect');
                setError(null);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted"
            >
              <ArrowRightLeft className="w-3.5 h-3.5" /> Redirect
            </button>
          </div>
        </div>
        <div className="relative mt-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search wiki articles by title, summary or d tag…"
            className="w-full rounded-xl border border-border bg-muted/40 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
      </div>

      {formMode === 'article' && (
        <form onSubmit={handlePublishArticle} className="border-b border-border px-4 py-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="wiki-title">Title</label>
              <input
                id="wiki-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={WIKI_MAX_TITLE}
                placeholder="Wiki"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="wiki-d">d tag (normalized)</label>
              <input
                id="wiki-d"
                value={dInput}
                onChange={(e) => setDInput(e.target.value)}
                placeholder="auto from title"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <p className="text-[10px] text-muted-foreground mt-1">Resolves to: <span className="font-mono">{normalizedD || '—'}</span></p>
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" htmlFor="wiki-summary">Summary</label>
            <input
              id="wiki-summary"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              maxLength={WIKI_MAX_SUMMARY}
              placeholder="Short description for lists"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" htmlFor="wiki-content">Content (Djot)</label>
            <textarea
              id="wiki-content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={WIKI_MAX_CONTENT}
              rows={7}
              placeholder={'Bitcoin is a [cryptocurrency][]...\n\n*strong* _emphasis_ `code`'}
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={resetForms} className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground">Cancel</button>
            <button
              type="submit"
              disabled={publishing || !normalizedD || !content.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
            >
              {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              Publish article
            </button>
          </div>
        </form>
      )}

      {formMode === 'redirect' && (
        <form onSubmit={handlePublishRedirect} className="border-b border-border px-4 py-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="wiki-redirect-d">Redirect d tag</label>
              <input
                id="wiki-redirect-d"
                value={redirectD}
                onChange={(e) => setRedirectD(e.target.value)}
                placeholder="btc"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <p className="text-[10px] text-muted-foreground mt-1">Normalized: <span className="font-mono">{normalizeWikiDTag(redirectD) || '—'}</span></p>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="wiki-target">Target article</label>
              <select
                id="wiki-target"
                value={targetKey}
                onChange={(e) => setTargetKey(e.target.value)}
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="">Select article…</option>
                {grouped.map((group) => (
                  <option key={group.d} value={group.d}>{group.best.parsed.title} ({group.d})</option>
                ))}
              </select>
            </div>
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={resetForms} className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground">Cancel</button>
            <button
              type="submit"
              disabled={publishing || !normalizeWikiDTag(redirectD) || !targetKey}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
            >
              {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRightLeft className="w-3.5 h-3.5" />}
              Publish redirect
            </button>
          </div>
        </form>
      )}

      {loading && grouped.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-16 px-4">
          <BookOpen className="w-10 h-10 mx-auto text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">{search ? 'No matching articles.' : 'No wiki articles yet.'}</p>
        </div>
      ) : (
        <div className="p-4 grid gap-3 sm:grid-cols-2">
          {filtered.map((group) => <WikiCard key={group.d} group={group} />)}
        </div>
      )}
    </div>
  );
}
