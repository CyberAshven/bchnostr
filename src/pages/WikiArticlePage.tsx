import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, BookOpen, GitFork, Pencil, Send, Loader2, Check, X, ArrowRightLeft } from 'lucide-react';
import { nip19, type Event } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrQuery, useNostrProfile } from '../hooks/useNostrQuery';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { timeAgo } from '../lib/utils';
import DjotContent from '../components/DjotContent';
import {
  WIKI_ARTICLE_KIND,
  WIKI_REDIRECT_KIND,
  WIKI_MERGE_REQUEST_KIND,
  WIKI_MAX_CONTENT,
  WIKI_MAX_SUMMARY,
  WIKI_MAX_TITLE,
  WIKI_MAX_MERGE_CONTENT,
  normalizeWikiDTag,
  parseWikiArticle,
  parseWikiRedirect,
  parseWikiMergeRequest,
  parseWikiAddress,
  wikiAddress,
  resolveWikiRedirectForPage,
  resolveMergeRequestStatus,
  buildWikiArticleTemplate,
  buildWikiMergeRequestTemplate,
  buildMergeRequestReactionTemplate,
  type MergeRequestStatus,
  type ParsedWikiArticle,
  type ParsedWikiMergeRequest,
  type ParsedWikiRedirect,
  type WikiCoordinate,
  type WikiReference,
} from '../lib/nip54';

interface ArticleRow {
  event: Event;
  parsed: ParsedWikiArticle;
}

function decodePubkeyParam(value: string | undefined): string | null {
  if (!value) return null;
  if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  try {
    const decoded = nip19.decode(value);
    if (decoded.type === 'npub') return decoded.data.toLowerCase();
    if (decoded.type === 'nprofile') return decoded.data.pubkey.toLowerCase();
  } catch {
    // fall through
  }
  return null;
}

function safeDecodeD(value: string | undefined): string {
  if (!value) return '';
  try { return decodeURIComponent(value); } catch { return value; }
}

const MAX_WIKI_MARKER_RENDER = 12;
const MAX_MERGE_REQUESTS_RENDER = 30;

function shortPubkey(pubkey: string): string {
  return pubkey.slice(0, 10) + '…';
}

function ReferenceBadge({ label, reference }: { label: string; reference: WikiReference }) {
  const coord = reference.address ? parseWikiAddress(reference.address) : null;
  if (coord) {
    return (
      <Link
        to={`/wiki/u/${coord.pubkey}/${encodeURIComponent(coord.d)}`}
        className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20"
      >
        <GitFork className="w-3 h-3" /> {label} {coord.d}
      </Link>
    );
  }
  if (reference.eventId) {
    return (
      <Link
        to={`/note/${reference.eventId}`}
        className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20"
      >
        <GitFork className="w-3 h-3" /> {label} {reference.eventId.slice(0, 8)}…
      </Link>
    );
  }
  return null;
}

function MergeRequestCard({
  request,
  status,
  destinationAddress,
  canDecide,
  deciding,
  onDecide,
  sourceLink,
}: {
  request: ParsedWikiMergeRequest;
  status: MergeRequestStatus;
  destinationAddress: string;
  canDecide: boolean;
  deciding: boolean;
  onDecide: (request: ParsedWikiMergeRequest, accept: boolean) => void;
  sourceLink: { to: string; label: string };
}) {
  const { profile } = useNostrProfile(request.pubkey);
  const authorName = profile?.name || (request.pubkey ? shortPubkey(request.pubkey) : 'Unknown');
  const statusStyle = status === 'accepted'
    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
    : status === 'rejected'
      ? 'bg-red-500/10 text-red-500'
      : 'bg-muted text-muted-foreground';
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2 flex-wrap">
        <Link to={request.pubkey ? `/profile/${request.pubkey}` : '#'} className="text-sm font-semibold hover:underline">
          {authorName}
        </Link>
        <span className="text-xs text-muted-foreground">{timeAgo(request.createdAt)}</span>
        <span className={`ml-auto text-[10px] font-semibold px-2 py-0.5 rounded-full uppercase ${statusStyle}`}>
          {status}
        </span>
      </div>
      {request.content && (
        <p className="mt-2 text-sm whitespace-pre-wrap break-words">{request.content}</p>
      )}
      <div className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground flex-wrap">
        <span>Source:</span>
        <Link to={sourceLink.to} className="text-primary hover:underline">{sourceLink.label}</Link>
        {request.baseEventId && (
          <>
            <span>· Based on</span>
            <Link to={`/note/${request.baseEventId}`} className="text-primary hover:underline font-mono">
              {request.baseEventId.slice(0, 8)}…
            </Link>
          </>
        )}
      </div>
      {canDecide && request.id && request.pubkey && (
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            disabled={deciding}
            onClick={() => onDecide(request, true)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500 text-white text-xs font-semibold hover:bg-emerald-600 disabled:opacity-40"
          >
            {deciding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />} Accept
          </button>
          <button
            type="button"
            disabled={deciding}
            onClick={() => onDecide(request, false)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-500 text-white text-xs font-semibold hover:bg-red-600 disabled:opacity-40"
          >
            {deciding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />} Reject
          </button>
          <span className="text-[10px] text-muted-foreground">Destination author reaction ({destinationAddress.slice(0, 14)}…)</span>
        </div>
      )}
    </div>
  );
}

export default function WikiArticlePage() {
  const { dTag, pubkey: pubkeyParam } = useParams<{ dTag: string; pubkey?: string }>();
  const navigate = useNavigate();
  const { user, setShowLoginDialog } = useAppContext();
  const { publish } = useNostrPublish();

  const routePubkey = useMemo(() => (pubkeyParam ? decodePubkeyParam(pubkeyParam) : null), [pubkeyParam]);
  const invalidPubkey = !!pubkeyParam && !routePubkey;
  const requestedD = useMemo(() => normalizeWikiDTag(safeDecodeD(dTag)), [dTag]);
  const [nowSec] = useState(() => Math.floor(Date.now() / 1000));

  const { events: articleEvents, loading, refetch } = useNostrQuery({
    filters: [{ kinds: [WIKI_ARTICLE_KIND], limit: 500 }],
    allRelays: true,
  });
  const { events: redirectEvents } = useNostrQuery({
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

  const redirects = useMemo<ParsedWikiRedirect[]>(() => {
    const out: ParsedWikiRedirect[] = [];
    for (const event of redirectEvents) {
      const parsed = parseWikiRedirect(event);
      if (parsed) out.push(parsed);
    }
    return out;
  }, [redirectEvents]);

  const articleIds = useMemo(() => articleRows.map((row) => row.event.id), [articleRows]);
  const { events: articleReactions } = useNostrQuery({
    filters: articleIds.length > 0 ? [{ kinds: [7], '#e': articleIds, limit: 1000 }] : [],
    enabled: articleIds.length > 0,
    allRelays: true,
  });
  const articleScores = useMemo(() => {
    const map = new Map<string, number>();
    for (const event of articleReactions) {
      if (event.kind !== 7 || event.content.trim() !== '+') continue;
      for (const tag of event.tags) {
        if (tag[0] === 'e' && tag[1]) map.set(tag[1], (map.get(tag[1]) || 0) + 1);
      }
    }
    return map;
  }, [articleReactions]);

  const resolution = useMemo(() => {
    if (invalidPubkey || !requestedD) {
      return { target: null as WikiCoordinate | null, path: [] as WikiCoordinate[], looped: false, followed: false };
    }
    const existingCoords = new Set(articleRows.map((row) => `${row.event.pubkey.toLowerCase()}:${row.parsed.d}`));
    return resolveWikiRedirectForPage({
      requestedD,
      routePubkey: routePubkey || undefined,
      redirects,
      nowSec,
      hasArticle: (coord) => existingCoords.has(`${coord.pubkey.toLowerCase()}:${coord.d}`),
    });
  }, [invalidPubkey, requestedD, routePubkey, redirects, articleRows, nowSec]);

  const targetD = resolution.target?.d || requestedD;
  const articlesForD = useMemo(
    () => articleRows
      .filter((row) => row.parsed.d === targetD)
      .sort((a, b) => {
        if (b.event.created_at !== a.event.created_at) return b.event.created_at - a.event.created_at;
        return a.event.id.localeCompare(b.event.id);
      }),
    [articleRows, targetD],
  );

  const article = useMemo<ArticleRow | null>(() => {
    if (invalidPubkey || !requestedD) return null;
    if (resolution.target) {
      const matches = articleRows.filter((row) =>
        row.parsed.d === resolution.target!.d && row.event.pubkey === resolution.target!.pubkey);
      if (matches.length > 0) {
        return [...matches].sort((a, b) => {
          if (b.event.created_at !== a.event.created_at) return b.event.created_at - a.event.created_at;
          return a.event.id.localeCompare(b.event.id);
        })[0];
      }
      if (routePubkey) return null;
    }
    if (routePubkey) return null;
    // Generic /wiki/:dTag fallback: pick highest-reacted/newest article for this d.
    const fallbackRows = articleRows.filter((row) => row.parsed.d === requestedD);
    if (fallbackRows.length === 0) return null;
    return [...fallbackRows].sort((a, b) => {
      const scoreDiff = (articleScores.get(b.event.id) || 0) - (articleScores.get(a.event.id) || 0);
      if (scoreDiff !== 0) return scoreDiff;
      if (b.event.created_at !== a.event.created_at) return b.event.created_at - a.event.created_at;
      return a.event.id.localeCompare(b.event.id);
    })[0];
  }, [invalidPubkey, requestedD, resolution, articleRows, routePubkey, articleScores]);

  const articleAddress = article ? wikiAddress(article.event.pubkey, article.parsed.d) : '';
  const sourceArticle = useMemo<ArticleRow | null>(() => {
    if (!user || !article) return null;
    const own = articlesForD.filter((row) => row.event.pubkey === user.pubkey);
    if (own.length === 0) return null;
    return [...own].sort((a, b) => b.event.created_at - a.event.created_at)[0];
  }, [user, article, articlesForD]);

  const { events: mrEvents, refetch: refetchMrs } = useNostrQuery({
    filters: articleAddress ? [{ kinds: [WIKI_MERGE_REQUEST_KIND], '#a': [articleAddress], limit: 100 }] : [],
    enabled: !!articleAddress,
    allRelays: true,
  });

  const mergeRequests = useMemo<ParsedWikiMergeRequest[]>(() => {
    const seen = new Set<string>();
    const out: ParsedWikiMergeRequest[] = [];
    for (const event of mrEvents) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      const parsed = parseWikiMergeRequest(event);
      if (parsed && parsed.destinationAddress === articleAddress) out.push(parsed);
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out;
  }, [mrEvents, articleAddress]);

  const mrIds = useMemo(() => mergeRequests.map((mr) => mr.id).filter((id): id is string => !!id), [mergeRequests]);
  const { events: mrReactionEvents, refetch: refetchMrReactions } = useNostrQuery({
    filters: mrIds.length > 0 ? [{ kinds: [7], '#e': mrIds, limit: 1000 }] : [],
    enabled: mrIds.length > 0,
    allRelays: true,
  });

  const [optimisticStatus, setOptimisticStatus] = useState<Record<string, MergeRequestStatus>>({});
  const [decidingId, setDecidingId] = useState<string | null>(null);

  const statusFor = (mr: ParsedWikiMergeRequest): MergeRequestStatus => {
    if (mr.id && optimisticStatus[mr.id]) return optimisticStatus[mr.id];
    if (!mr.id) return 'pending';
    return resolveMergeRequestStatus(mr.destinationPubkey, mr.id, mrReactionEvents);
  };

  // Editor state
  const [editorMode, setEditorMode] = useState<'edit' | 'fork' | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editContent, setEditContent] = useState('');
  const [forkDefer, setForkDefer] = useState(false);
  const [savingArticle, setSavingArticle] = useState(false);
  const [articleError, setArticleError] = useState<string | null>(null);

  const openEditor = (mode: 'edit' | 'fork') => {
    if (!user) { setShowLoginDialog(true); return; }
    if (!article) return;
    setEditorMode(mode);
    setEditTitle(article.parsed.title);
    setEditSummary(article.parsed.summary);
    setEditContent(article.parsed.content);
    setForkDefer(false);
    setArticleError(null);
  };

  const handleSaveArticle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !article || !editorMode) { setShowLoginDialog(true); return; }
    setArticleError(null);
    setSavingArticle(true);
    try {
      const originalRef: WikiReference = {
        address: wikiAddress(article.event.pubkey, article.parsed.d),
        eventId: article.event.id,
      };
      const template = buildWikiArticleTemplate({
        d: article.parsed.d,
        title: editTitle.trim() || article.parsed.d,
        summary: editSummary.trim() || undefined,
        content: editContent,
        forks: editorMode === 'fork' ? [originalRef] : article.parsed.forks,
        defers: editorMode === 'fork'
          ? (forkDefer ? [originalRef] : [])
          : article.parsed.defers,
      });
      await publish(template);
      const targetD = article.parsed.d;
      setEditorMode(null);
      if (editorMode === 'fork') {
        navigate(`/wiki/u/${user.pubkey}/${encodeURIComponent(targetD)}`);
      } else {
        setTimeout(() => { void refetch(); }, 500);
      }
    } catch (err) {
      setArticleError(err instanceof Error ? err.message : 'Failed to publish article');
    } finally {
      setSavingArticle(false);
    }
  };

  // Merge request create state
  const [mrContent, setMrContent] = useState('');
  const [creatingMr, setCreatingMr] = useState(false);
  const [mrError, setMrError] = useState<string | null>(null);

  const handleCreateMr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !article || !sourceArticle) return;
    setMrError(null);
    setCreatingMr(true);
    try {
      const template = buildWikiMergeRequestTemplate({
        destination: { pubkey: article.event.pubkey, d: article.parsed.d },
        sourceEventId: sourceArticle.event.id,
        baseEventId: article.event.id,
        content: mrContent.trim(),
      });
      await publish(template);
      setMrContent('');
      setTimeout(() => { void refetchMrs(); }, 500);
    } catch (err) {
      setMrError(err instanceof Error ? err.message : 'Failed to create merge request');
    } finally {
      setCreatingMr(false);
    }
  };

  const handleDecide = async (request: ParsedWikiMergeRequest, accept: boolean) => {
    if (!user || !article || !request.id || !request.pubkey || !articleAddress) return;
    if (user.pubkey !== article.event.pubkey) return;
    setDecidingId(request.id);
    try {
      const template = buildMergeRequestReactionTemplate({
        mergeRequestId: request.id,
        mergeRequestAuthor: request.pubkey,
        destinationAddress: articleAddress,
        accept,
      });
      await publish(template);
      setOptimisticStatus((prev) => ({ ...prev, [request.id!]: accept ? 'accepted' : 'rejected' }));
      setTimeout(() => { void refetchMrReactions(); }, 500);
    } catch {
      // Leave status unchanged on failure.
    } finally {
      setDecidingId(null);
    }
  };

  if (invalidPubkey || !requestedD) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12 text-center">
        <BookOpen className="w-10 h-10 mx-auto text-muted-foreground/30 mb-3" />
        <p className="text-sm text-muted-foreground">Invalid wiki article address.</p>
        <Link to="/wiki" className="text-primary text-sm hover:underline mt-3 inline-block">Back to wiki</Link>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto">
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-md border-b border-border px-4 py-3 flex items-center gap-3">
        <button
          type="button"
          onClick={() => {
            if (window.history.length > 1) navigate(-1);
            else navigate('/wiki');
          }}
          className="p-1.5 rounded-xl hover:bg-muted transition-colors"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <h1 className="text-base font-bold truncate">{article ? article.parsed.title : 'Wiki'}</h1>
        <Link to="/wiki" className="ml-auto text-xs text-primary hover:underline">Wiki</Link>
      </div>

      {loading && !article ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      ) : !article ? (
        <div className="text-center py-16 px-4">
          <BookOpen className="w-10 h-10 mx-auto text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">Article not found for “{requestedD}”.</p>
          <Link to="/wiki" className="text-primary text-sm hover:underline mt-3 inline-block">Browse or create articles</Link>
        </div>
      ) : (
        <div className="p-4 space-y-4">
          {resolution.followed && resolution.target && (
            <div className="rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-xs flex items-center gap-2">
              <ArrowRightLeft className="w-3.5 h-3.5 text-primary shrink-0" />
              <span>
                Redirected from <span className="font-mono">{requestedD}</span> to{' '}
                <span className="font-mono">{resolution.target.d}</span>
              </span>
            </div>
          )}

          <article className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-start gap-2 flex-wrap">
              <h2 className="text-xl font-bold break-words">{article.parsed.title}</h2>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-muted text-muted-foreground">/{article.parsed.d}</span>
            </div>
            {article.parsed.summary && (
              <p className="mt-1.5 text-sm text-muted-foreground break-words">{article.parsed.summary}</p>
            )}
            <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
              <Link to={`/profile/${article.event.pubkey}`} className="hover:underline font-mono">
                {shortPubkey(article.event.pubkey)}
              </Link>
              <span>·</span>
              <span>{timeAgo(article.event.created_at)}</span>
              <span>·</span>
              <Link to={`/wiki/u/${article.event.pubkey}/${encodeURIComponent(article.parsed.d)}`} className="text-primary hover:underline">
                permalink
              </Link>
              <span>·</span>
              <Link to={`/note/${article.event.id}`} className="text-primary hover:underline">
                replies
              </Link>
              {(articleScores.get(article.event.id) || 0) > 0 && (
                <span className="ml-auto text-emerald-600 dark:text-emerald-400">
                  +{articleScores.get(article.event.id)}
                </span>
              )}
            </div>

            {(article.parsed.forks.length > 0 || article.parsed.defers.length > 0) && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {article.parsed.forks.slice(0, MAX_WIKI_MARKER_RENDER).map((ref, i) => (
                  <ReferenceBadge key={`fork-${i}`} label="Forked from" reference={ref} />
                ))}
                {article.parsed.defers.slice(0, MAX_WIKI_MARKER_RENDER).map((ref, i) => (
                  <ReferenceBadge key={`defer-${i}`} label="Defers to" reference={ref} />
                ))}
                {(article.parsed.forks.length > MAX_WIKI_MARKER_RENDER || article.parsed.defers.length > MAX_WIKI_MARKER_RENDER) && (
                  <span className="text-[10px] text-muted-foreground px-2 py-0.5">
                    +{Math.max(0, article.parsed.forks.length - MAX_WIKI_MARKER_RENDER)
                      + Math.max(0, article.parsed.defers.length - MAX_WIKI_MARKER_RENDER)} more markers
                  </span>
                )}
              </div>
            )}

            <div className="mt-4 border-t border-border/60 pt-3">
              <DjotContent content={article.parsed.content} />
            </div>

            {user && (
              <div className="mt-4 pt-3 border-t border-border/60 flex flex-wrap gap-2">
                {user.pubkey === article.event.pubkey ? (
                  <button
                    type="button"
                    onClick={() => openEditor('edit')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted"
                  >
                    <Pencil className="w-3.5 h-3.5" /> Edit article
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openEditor('fork')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted"
                  >
                    <GitFork className="w-3.5 h-3.5" /> Fork article
                  </button>
                )}
              </div>
            )}
          </article>

          {editorMode && (
            <form onSubmit={handleSaveArticle} className="rounded-2xl border border-primary/30 bg-card p-4 space-y-3">
              <h3 className="text-sm font-bold">{editorMode === 'edit' ? 'Edit article' : 'Fork article'}</h3>
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="wiki-edit-title">Title</label>
                <input
                  id="wiki-edit-title"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  maxLength={WIKI_MAX_TITLE}
                  className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="wiki-edit-summary">Summary</label>
                <input
                  id="wiki-edit-summary"
                  value={editSummary}
                  onChange={(e) => setEditSummary(e.target.value)}
                  maxLength={WIKI_MAX_SUMMARY}
                  className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="wiki-edit-content">Content (Djot)</label>
                <textarea
                  id="wiki-edit-content"
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  maxLength={WIKI_MAX_CONTENT}
                  rows={10}
                  className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
                />
              </div>
              {editorMode === 'fork' && (
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input type="checkbox" checked={forkDefer} onChange={(e) => setForkDefer(e.target.checked)} />
                  Add a <span className="font-mono">defer</span> marker to the leading article as well
                </label>
              )}
              {articleError && <p className="text-xs text-red-500">{articleError}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setEditorMode(null)} className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground">Cancel</button>
                <button
                  type="submit"
                  disabled={savingArticle || !editContent.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
                >
                  {savingArticle ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  {editorMode === 'edit' ? 'Save changes' : 'Publish fork'}
                </button>
              </div>
            </form>
          )}

          <section className="space-y-3">
            <h3 className="text-sm font-bold flex items-center gap-2">
              Merge requests
              <span className="text-xs font-normal text-muted-foreground">({mergeRequests.length})</span>
            </h3>

            {user && user.pubkey !== article.event.pubkey && (
              sourceArticle ? (
                <form onSubmit={handleCreateMr} className="rounded-2xl border border-border bg-card p-4 space-y-2">
                  <p className="text-xs font-semibold">Request merge from your fork</p>
                  <textarea
                    value={mrContent}
                    onChange={(e) => setMrContent(e.target.value)}
                    maxLength={WIKI_MAX_MERGE_CONTENT}
                    rows={3}
                    placeholder="Explain what changed in your fork…"
                    className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
                  />
                  {mrError && <p className="text-xs text-red-500">{mrError}</p>}
                  <button
                    type="submit"
                    disabled={creatingMr}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
                  >
                    {creatingMr ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    Create merge request
                  </button>
                </form>
              ) : (
                <p className="text-xs text-muted-foreground rounded-xl border border-dashed border-border p-3">
                  Fork this article first to draft a merge request.
                </p>
              )
            )}

            {mergeRequests.length === 0 ? (
              <p className="text-xs text-muted-foreground">No merge requests for this article yet.</p>
            ) : (
              <>
                {mergeRequests.slice(0, MAX_MERGE_REQUESTS_RENDER).map((mr, i) => {
                  const sourceRow = articleRows.find((row) => row.event.id === mr.sourceEventId);
                  const sourceLink = sourceRow
                    ? {
                      to: `/wiki/u/${sourceRow.event.pubkey}/${encodeURIComponent(sourceRow.parsed.d)}`,
                      label: `${sourceRow.parsed.title} (${shortPubkey(sourceRow.event.pubkey)})`,
                    }
                    : { to: `/note/${mr.sourceEventId}`, label: `${mr.sourceEventId.slice(0, 10)}…` };
                  const mrKey = mr.id || `mr-${i}`;
                  return (
                    <MergeRequestCard
                      key={mrKey}
                      request={mr}
                      status={statusFor(mr)}
                      destinationAddress={articleAddress}
                      canDecide={!!user && user.pubkey === article.event.pubkey}
                      deciding={!!mr.id && decidingId === mr.id}
                      onDecide={(request, accept) => { void handleDecide(request, accept); }}
                      sourceLink={sourceLink}
                    />
                  );
                })}
                {mergeRequests.length > MAX_MERGE_REQUESTS_RENDER && (
                  <p className="text-xs text-muted-foreground">
                    Showing {MAX_MERGE_REQUESTS_RENDER} of {mergeRequests.length} merge requests.
                  </p>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
