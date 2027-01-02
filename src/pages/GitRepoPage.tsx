import React, { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft, GitBranch, GitPullRequest, FileText, Tag, Send, Loader2, Plus, Copy, Check, ExternalLink, AlertTriangle,
} from 'lucide-react';
import { nip19, type Event } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrQuery, useNostrProfile } from '../hooks/useNostrQuery';
import { useNostrPublish, getRelays } from '../hooks/useNostrPublish';
import { timeAgo } from '../lib/utils';
import {
  REPO_ANNOUNCEMENT_KIND,
  REPO_STATE_KIND,
  ISSUE_KIND,
  PATCH_KIND,
  PR_KIND,
  PR_UPDATE_KIND,
  STATUS_KINDS,
  STATUS_OPEN_KIND,
  STATUS_APPLIED_KIND,
  STATUS_CLOSED_KIND,
  STATUS_DRAFT_KIND,
  PATCH_MAX_BYTES,
  GIT_MAX_CONTENT,
  buildNostrCloneUrl,
  buildNostrNaddrCloneUrl,
  buildIssueTemplate,
  buildPatchTemplate,
  buildPullRequestTemplate,
  buildStatusTemplate,
  byteLength,
  isValidRepoDTag,
  mergeRepoRelays,
  parseIssue,
  parsePatch,
  parsePullRequest,
  parsePrUpdate,
  parseRepoAnnouncement,
  parseRepoState,
  repoAddress,
  resolveStatus,
  statusLabel,
  type ParsedIssue,
  type ParsedPatch,
  type ParsedPrUpdate,
  type ParsedPullRequest,
  type ParsedRepoAnnouncement,
  type ParsedRepoState,
  type StatusKind,
} from '../lib/nip34';

type Tab = 'issues' | 'patches' | 'prs';

interface IssueRow { event: Event; parsed: ParsedIssue }
interface PatchRow { event: Event; parsed: ParsedPatch }
interface PrRow { event: Event; parsed: ParsedPullRequest }

function decodeOwner(value: string | undefined): string | null {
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

function safeDecode(value: string | undefined): string {
  if (!value) return '';
  try { return decodeURIComponent(value); } catch { return value; }
}

function AuthorName({ pubkey }: { pubkey: string }) {
  const { profile } = useNostrProfile(pubkey);
  return (
    <Link to={`/profile/${pubkey}`} className="hover:underline font-semibold">
      {profile?.name || pubkey.slice(0, 10) + '…'}
    </Link>
  );
}

function StatusBadge({ kind, rootKind }: { kind: StatusKind; rootKind?: number }) {
  const cls = kind === STATUS_OPEN_KIND
    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
    : kind === STATUS_APPLIED_KIND
      ? 'bg-purple-500/10 text-purple-600 dark:text-purple-400'
      : kind === STATUS_CLOSED_KIND
        ? 'bg-red-500/10 text-red-500'
        : 'bg-muted text-muted-foreground';
  return (
    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${cls}`}>
      {statusLabel(kind, rootKind)}
    </span>
  );
}

function StatusControl({
  current,
  rootKind,
  busy,
  onChange,
}: {
  current: StatusKind;
  rootKind: number;
  busy: boolean;
  onChange: (kind: StatusKind) => void;
}) {
  return (
    <label className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
      {busy && <Loader2 className="w-3 h-3 animate-spin" />}
      <select
        value={current}
        disabled={busy}
        onChange={(e) => {
          const next = Number(e.target.value) as StatusKind;
          if (next !== current) onChange(next);
        }}
        className="rounded-lg border border-border bg-background px-2 py-1 text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary/40"
        aria-label="Set status"
      >
        <option value={STATUS_OPEN_KIND}>{statusLabel(STATUS_OPEN_KIND, rootKind)}</option>
        <option value={STATUS_APPLIED_KIND}>{statusLabel(STATUS_APPLIED_KIND, rootKind)}</option>
        <option value={STATUS_CLOSED_KIND}>{statusLabel(STATUS_CLOSED_KIND, rootKind)}</option>
        <option value={STATUS_DRAFT_KIND}>{statusLabel(STATUS_DRAFT_KIND, rootKind)}</option>
      </select>
    </label>
  );
}

function splitLines(value: string): string[] {
  return value.split(/[\n,]+/).map((v) => v.trim()).filter(Boolean);
}

function splitLabels(value: string): string[] {
  return value.split(/[,\n]+/).map((v) => v.trim()).filter(Boolean);
}

export default function GitRepoPage() {
  const { owner: ownerParam, dTag: dParam } = useParams<{ owner: string; dTag: string }>();
  const owner = useMemo(() => decodeOwner(ownerParam), [ownerParam]);
  const d = useMemo(() => safeDecode(dParam), [dParam]);
  const validRoute = !!owner && isValidRepoDTag(d);
  const { user, setShowLoginDialog } = useAppContext();
  const { publish } = useNostrPublish();

  const [tab, setTab] = useState<Tab>('issues');
  const [formOpen, setFormOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState<string | null>(null);
  const [statusOverrides, setStatusOverrides] = useState<Record<string, StatusKind>>({});
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const [issueSubject, setIssueSubject] = useState('');
  const [issueLabels, setIssueLabels] = useState('');
  const [issueContent, setIssueContent] = useState('');
  const [patchContent, setPatchContent] = useState('');
  const [patchRoot, setPatchRoot] = useState(true);
  const [prSubject, setPrSubject] = useState('');
  const [prContent, setPrContent] = useState('');
  const [prCommit, setPrCommit] = useState('');
  const [prClone, setPrClone] = useState('');
  const [prBranch, setPrBranch] = useState('');
  const [prLabels, setPrLabels] = useState('');

  const { events: repoEvents, loading: repoLoading } = useNostrQuery({
    filters: validRoute ? [{ kinds: [REPO_ANNOUNCEMENT_KIND], authors: [owner!], '#d': [d], limit: 5 }] : [],
    enabled: validRoute,
    allRelays: true,
  });

  const repo = useMemo<ParsedRepoAnnouncement | null>(() => {
    const parsed = repoEvents.map(parseRepoAnnouncement).filter((r): r is ParsedRepoAnnouncement => !!r);
    if (parsed.length === 0) return null;
    return parsed.sort((a, b) => b.createdAt - a.createdAt)[0];
  }, [repoEvents]);

  const { events: stateEvents } = useNostrQuery({
    filters: validRoute ? [{ kinds: [REPO_STATE_KIND], authors: [owner!], '#d': [d], limit: 5 }] : [],
    enabled: validRoute,
    allRelays: true,
  });

  const repoState = useMemo<ParsedRepoState | null>(() => {
    const parsed = stateEvents.map(parseRepoState).filter((s): s is ParsedRepoState => !!s);
    if (parsed.length === 0) return null;
    return parsed.sort((a, b) => b.createdAt - a.createdAt)[0];
  }, [stateEvents]);

  const repoAddr = repo
    ? repo.address
    : (validRoute ? repoAddress(owner!, d) : '');

  const { events: issueEvents, loading: issuesLoading, refetch: refetchIssues } = useNostrQuery({
    filters: repo ? [{ kinds: [ISSUE_KIND], '#a': [repoAddr], limit: 150 }] : [],
    enabled: !!repo,
    allRelays: true,
  });
  const { events: patchEvents, loading: patchesLoading, refetch: refetchPatches } = useNostrQuery({
    filters: repo ? [{ kinds: [PATCH_KIND], '#a': [repoAddr], limit: 150 }] : [],
    enabled: !!repo,
    allRelays: true,
  });
  const { events: prEvents, loading: prsLoading, refetch: refetchPrs } = useNostrQuery({
    filters: repo ? [{ kinds: [PR_KIND], '#a': [repoAddr], limit: 150 }] : [],
    enabled: !!repo,
    allRelays: true,
  });

  const issueRows = useMemo<IssueRow[]>(() => {
    const seen = new Set<string>();
    const out: IssueRow[] = [];
    for (const event of issueEvents) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      const parsed = parseIssue(event);
      if (parsed && parsed.repoAddress === repoAddr) out.push({ event, parsed });
    }
    return out.sort((a, b) => b.event.created_at - a.event.created_at);
  }, [issueEvents, repoAddr]);

  const patchRows = useMemo<PatchRow[]>(() => {
    const seen = new Set<string>();
    const out: PatchRow[] = [];
    for (const event of patchEvents) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      const parsed = parsePatch(event);
      if (parsed && parsed.repoAddress === repoAddr) out.push({ event, parsed });
    }
    return out.sort((a, b) => b.event.created_at - a.event.created_at);
  }, [patchEvents, repoAddr]);

  const prRows = useMemo<PrRow[]>(() => {
    const seen = new Set<string>();
    const out: PrRow[] = [];
    for (const event of prEvents) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      const parsed = parsePullRequest(event);
      if (parsed && parsed.repoAddress === repoAddr) out.push({ event, parsed });
    }
    return out.sort((a, b) => b.event.created_at - a.event.created_at);
  }, [prEvents, repoAddr]);

  const prIds = useMemo(() => prRows.map((row) => row.event.id), [prRows]);
  const { events: prUpdateEvents } = useNostrQuery({
    filters: prIds.length > 0 ? [{ kinds: [PR_UPDATE_KIND], '#E': prIds, limit: 200 }] : [],
    enabled: prIds.length > 0,
    allRelays: true,
  });

  const latestPrUpdates = useMemo(() => {
    const map = new Map<string, ParsedPrUpdate>();
    for (const event of prUpdateEvents) {
      const parsed = parsePrUpdate(event);
      if (!parsed) continue;
      const existing = map.get(parsed.prEventId);
      if (!existing || parsed.createdAt > existing.createdAt) map.set(parsed.prEventId, parsed);
    }
    return map;
  }, [prUpdateEvents]);

  const rootIds = useMemo(() => [
    ...issueRows.map((r) => r.event.id),
    ...patchRows.map((r) => r.event.id),
    ...prRows.map((r) => r.event.id),
  ], [issueRows, patchRows, prRows]);

  const { events: statusEvents, refetch: refetchStatuses } = useNostrQuery({
    filters: repo && rootIds.length > 0 ? [
      { kinds: [...STATUS_KINDS], '#e': rootIds, limit: 500 },
      { kinds: [...STATUS_KINDS], '#a': [repoAddr], limit: 500 },
    ] : [],
    enabled: !!repo && rootIds.length > 0,
    allRelays: true,
  });

  const statusKindFor = (event: Event): StatusKind => {
    if (statusOverrides[event.id]) return statusOverrides[event.id];
    return resolveStatus({
      root: { id: event.id, kind: event.kind, pubkey: event.pubkey },
      repo: repo ? { pubkey: repo.pubkey, maintainers: repo.maintainers } : null,
      events: statusEvents,
    }).kind;
  };

  const canManage = (event: Event): boolean => {
    if (!user || !repo) return false;
    return user.pubkey === event.pubkey || user.pubkey === repo.pubkey || repo.maintainers.includes(user.pubkey);
  };

  const handleSetStatus = async (rootEvent: Event, kind: StatusKind) => {
    if (!user) { setShowLoginDialog(true); return; }
    if (!repo) return;
    setFormError(null);
    setStatusBusy(rootEvent.id);
    try {
      const template = buildStatusTemplate({
        kind,
        rootEventId: rootEvent.id,
        rootAuthor: rootEvent.pubkey,
        repo: repo.address,
        repoOwner: repo.pubkey,
        repoEuc: repo.euc,
        content: '',
      });
      await publish(template, { relays: mergeRepoRelays(repo.relays, getRelays()) });
      setStatusOverrides((prev) => ({ ...prev, [rootEvent.id]: kind }));
      setTimeout(() => { void refetchStatuses(); }, 500);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to publish status');
    } finally {
      setStatusBusy(null);
    }
  };

  const nostrCloneUrls = useMemo(() => {
    if (!repo) return [] as string[];
    const out: string[] = [];
    try {
      out.push(buildNostrNaddrCloneUrl({ pubkey: repo.pubkey, d: repo.d, relays: repo.relays }));
    } catch { /* ignore */ }
    try {
      const npub = nip19.npubEncode(repo.pubkey);
      out.push(buildNostrCloneUrl({
        authority: npub,
        identifier: repo.d,
        ...(repo.relays[0] ? { relayHint: repo.relays[0] } : {}),
      }));
    } catch { /* ignore */ }
    return out;
  }, [repo]);

  const copyCloneUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(null), 1500);
    } catch { /* ignore */ }
  };

  const openForm = () => {
    if (!user) { setShowLoginDialog(true); return; }
    setFormError(null);
    if (tab === 'prs' && !prClone && repo) {
      setPrClone(repo.clone.join('\n') || nostrCloneUrls[0] || '');
    }
    setFormOpen(v => !v);
  };

  const switchTab = (next: Tab) => {
    setTab(next);
    setFormOpen(false);
    setFormError(null);
  };

  const handleCreateIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !repo) { setShowLoginDialog(true); return; }
    setFormError(null);
    setPublishing(true);
    try {
      const template = buildIssueTemplate({
        repo: repo.address,
        subject: issueSubject.trim() || undefined,
        labels: splitLabels(issueLabels),
        content: issueContent,
        repoEuc: repo.euc,
      });
      await publish(template, { relays: mergeRepoRelays(repo.relays, getRelays()) });
      setIssueSubject('');
      setIssueLabels('');
      setIssueContent('');
      setFormOpen(false);
      setTimeout(() => { void refetchIssues(); }, 500);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to publish issue');
    } finally {
      setPublishing(false);
    }
  };

  const handleCreatePatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !repo) { setShowLoginDialog(true); return; }
    setFormError(null);
    setPublishing(true);
    try {
      const template = buildPatchTemplate({
        repo: repo.address,
        repoEuc: repo.euc,
        root: patchRoot,
        content: patchContent,
      });
      await publish(template, { relays: mergeRepoRelays(repo.relays, getRelays()) });
      setPatchContent('');
      setFormOpen(false);
      setTimeout(() => { void refetchPatches(); }, 500);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to publish patch');
    } finally {
      setPublishing(false);
    }
  };

  const handleCreatePr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !repo) { setShowLoginDialog(true); return; }
    setFormError(null);
    setPublishing(true);
    try {
      const template = buildPullRequestTemplate({
        repo: repo.address,
        repoEuc: repo.euc,
        subject: prSubject,
        labels: splitLabels(prLabels),
        commit: prCommit.trim(),
        clone: splitLines(prClone),
        branchName: prBranch.trim() || undefined,
        content: prContent,
      });
      await publish(template, { relays: mergeRepoRelays(repo.relays, getRelays()) });
      setPrSubject('');
      setPrContent('');
      setPrCommit('');
      setPrBranch('');
      setPrLabels('');
      setFormOpen(false);
      setTimeout(() => { void refetchPrs(); }, 500);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to publish pull request');
    } finally {
      setPublishing(false);
    }
  };

  if (!validRoute) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12 text-center">
        <GitBranch className="w-10 h-10 mx-auto text-muted-foreground/30 mb-3" />
        <p className="text-sm text-muted-foreground">Invalid repository address.</p>
        <Link to="/git" className="text-primary text-sm hover:underline mt-3 inline-block">Back to repositories</Link>
      </div>
    );
  }

  if (!repoLoading && !repo) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12 text-center">
        <GitBranch className="w-10 h-10 mx-auto text-muted-foreground/30 mb-3" />
        <p className="text-sm text-muted-foreground">Repository announcement not found.</p>
        <Link to="/git" className="text-primary text-sm hover:underline mt-3 inline-block">Back to repositories</Link>
      </div>
    );
  }

  if (!repo) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  const patchBytes = byteLength(patchContent);
  const activeLoading = tab === 'issues' ? issuesLoading : tab === 'patches' ? patchesLoading : prsLoading;

  return (
    <div className="max-w-3xl mx-auto">
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-md border-b border-border px-4 py-3 flex items-center gap-3">
        <Link to="/git" className="p-1.5 rounded-xl hover:bg-muted transition-colors" aria-label="Back to repositories">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div className="min-w-0">
          <h1 className="text-base font-bold truncate">{repo.name}</h1>
          <p className="text-[10px] font-mono text-muted-foreground truncate">{repo.d}</p>
        </div>
        <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <GitBranch className="w-3.5 h-3.5" />
          <span>{repoState?.refs.length || 0} refs</span>
        </div>
      </div>

      <div className="p-4 space-y-4">
        <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
          {repo.description && <p className="text-sm break-words">{repo.description}</p>}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <AuthorName pubkey={repo.pubkey} />
            <span>·</span>
            <span className="font-mono">{repo.address}</span>
          </div>
          {repo.topics.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {repo.topics.slice(0, 20).map((topic) => (
                <span key={topic} className="text-[10px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">#{topic}</span>
              ))}
              {repo.topics.length > 20 && (
                <span className="text-[10px] text-muted-foreground">+{repo.topics.length - 20} more</span>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 text-xs">
            <div>
              <h3 className="font-semibold mb-1">Clone</h3>
              <div className="space-y-1">
                {[...repo.clone.slice(0, 20), ...nostrCloneUrls].map((url) => (
                  <div key={url} className="flex items-start gap-1.5 rounded-lg bg-muted/40 px-2 py-1">
                    <code className="font-mono break-all flex-1 text-[11px]">{url}</code>
                    <button
                      type="button"
                      onClick={() => { void copyCloneUrl(url); }}
                      className="shrink-0 text-muted-foreground hover:text-primary"
                      title="Copy clone URL"
                    >
                      {copiedUrl === url ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                ))}
                {repo.clone.length === 0 && nostrCloneUrls.length === 0 && (
                  <p className="text-muted-foreground">No clone URLs published.</p>
                )}
              </div>
            </div>
            <div className="space-y-2">
              {repo.web.length > 0 && (
                <div>
                  <h3 className="font-semibold mb-1">Web</h3>
                  <div className="space-y-1">
                    {repo.web.slice(0, 10).map((url) => (
                      <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-primary hover:underline break-all">
                        <ExternalLink className="w-3 h-3 shrink-0" /> {url}
                      </a>
                    ))}
                  </div>
                </div>
              )}
              {repo.relays.length > 0 && (
                <div>
                  <h3 className="font-semibold mb-1">Relays</h3>
                  <div className="flex flex-wrap gap-1">
                    {repo.relays.slice(0, 20).map((relay) => (
                      <code key={relay} className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground break-all">{relay}</code>
                    ))}
                  </div>
                </div>
              )}
              {repo.euc && (
                <div>
                  <h3 className="font-semibold mb-1">Earliest unique commit</h3>
                  <code className="text-[10px] font-mono text-muted-foreground break-all">{repo.euc}</code>
                </div>
              )}
              {repo.maintainers.length > 0 && (
                <div>
                  <h3 className="font-semibold mb-1">Maintainers</h3>
                  <div className="flex flex-wrap gap-2">
                    {repo.maintainers.slice(0, 30).map((pk) => <AuthorName key={pk} pubkey={pk} />)}
                    {repo.maintainers.length > 30 && (
                      <span className="text-[10px] text-muted-foreground">+{repo.maintainers.length - 30} more</span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {repo.forkOf && (
            <div className="text-xs text-muted-foreground">
              Fork of <code className="font-mono text-[11px] break-all">{repo.forkOf.reference}</code>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 mb-2">
            <GitBranch className="w-4 h-4 text-primary" />
            <h2 className="text-sm font-bold">Repository state</h2>
            {repoState?.head && (
              <span className="ml-auto text-[10px] font-mono px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                HEAD {repoState.head}
              </span>
            )}
          </div>
          {!repoState ? (
            <p className="text-xs text-muted-foreground">No kind 30618 state announcement yet.</p>
          ) : repoState.refs.length === 0 ? (
            <p className="text-xs text-muted-foreground">No branch or tag refs in the state event.</p>
          ) : (
            <div className="space-y-2">
              {(['heads', 'tags'] as const).map((type) => {
                const refs = repoState.refs.filter((ref) => ref.type === type);
                if (refs.length === 0) return null;
                return (
                  <div key={type}>
                    <p className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">{type}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {refs.slice(0, 60).map((ref) => (
                        <span key={`${type}:${ref.name}`} className="inline-flex items-center gap-1 text-[11px] rounded-lg bg-muted/50 px-2 py-1">
                          {type === 'tags' ? <Tag className="w-3 h-3 text-primary" /> : <GitBranch className="w-3 h-3 text-primary" />}
                          <span className="font-mono">{ref.name}</span>
                          <span className="font-mono text-muted-foreground" title={ref.commit}>{ref.commit.slice(0, 8)}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <div className="flex items-center gap-1.5 border-b border-border">
          {([
            { id: 'issues' as Tab, label: 'Issues', count: issueRows.length, icon: FileText },
            { id: 'patches' as Tab, label: 'Patches', count: patchRows.length, icon: Send },
            { id: 'prs' as Tab, label: 'Pull requests', count: prRows.length, icon: GitPullRequest },
          ]).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => switchTab(item.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-colors ${
                tab === item.id ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <item.icon className="w-3.5 h-3.5" />
              {item.label}
              <span className="text-[10px] text-muted-foreground">({item.count})</span>
            </button>
          ))}
          <button
            type="button"
            onClick={openForm}
            className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 mb-1 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
          >
            <Plus className="w-3.5 h-3.5" />
            {tab === 'issues' ? 'Issue' : tab === 'patches' ? 'Patch' : 'PR'}
          </button>
        </div>

        {formError && !formOpen && (
          <p className="text-xs text-red-500 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" /> {formError}</p>
        )}

        {formOpen && tab === 'issues' && (
          <form onSubmit={handleCreateIssue} className="rounded-2xl border border-border bg-card p-4 space-y-3">
            <h3 className="text-sm font-bold">New issue</h3>
            <input
              value={issueSubject}
              onChange={(e) => setIssueSubject(e.target.value)}
              placeholder="Subject"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <input
              value={issueLabels}
              onChange={(e) => setIssueLabels(e.target.value)}
              placeholder="Labels (comma separated, optional)"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <textarea
              value={issueContent}
              onChange={(e) => setIssueContent(e.target.value)}
              maxLength={GIT_MAX_CONTENT}
              rows={4}
              placeholder="Describe the issue…"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
            />
            {formError && <p className="text-xs text-red-500">{formError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setFormOpen(false)} className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground">Cancel</button>
              <button type="submit" disabled={publishing || !issueContent.trim()} className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40">
                {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Publish issue
              </button>
            </div>
          </form>
        )}

        {formOpen && tab === 'patches' && (
          <form onSubmit={handleCreatePatch} className="rounded-2xl border border-border bg-card p-4 space-y-3">
            <h3 className="text-sm font-bold">New patch</h3>
            <p className="text-xs text-muted-foreground">Paste a <code className="font-mono">git format-patch</code> email. Maximum {PATCH_MAX_BYTES / 1024} KiB.</p>
            <textarea
              value={patchContent}
              onChange={(e) => setPatchContent(e.target.value)}
              rows={8}
              placeholder="From 0123... Mon Sep 17 00:00:00 2001&#10;From: ...&#10;Subject: [PATCH] ..."
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
            />
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input type="checkbox" checked={patchRoot} onChange={(e) => setPatchRoot(e.target.checked)} />
                Mark as root patch (t=root)
              </label>
              <span className={`text-[11px] font-mono ${patchBytes > PATCH_MAX_BYTES ? 'text-red-500' : 'text-muted-foreground'}`}>
                {patchBytes} / {PATCH_MAX_BYTES} bytes
              </span>
            </div>
            {formError && <p className="text-xs text-red-500">{formError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setFormOpen(false)} className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground">Cancel</button>
              <button
                type="submit"
                disabled={publishing || !patchContent.trim() || patchBytes > PATCH_MAX_BYTES}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
              >
                {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Publish patch
              </button>
            </div>
          </form>
        )}

        {formOpen && tab === 'prs' && (
          <form onSubmit={handleCreatePr} className="rounded-2xl border border-border bg-card p-4 space-y-3">
            <h3 className="text-sm font-bold">New pull request</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                value={prSubject}
                onChange={(e) => setPrSubject(e.target.value)}
                maxLength={200}
                placeholder="PR subject"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <input
                value={prCommit}
                onChange={(e) => setPrCommit(e.target.value)}
                placeholder="Commit id (40 or 64 hex)"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <textarea
              value={prContent}
              onChange={(e) => setPrContent(e.target.value)}
              maxLength={GIT_MAX_CONTENT}
              rows={4}
              placeholder="Describe the changes…"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
            />
            <textarea
              value={prClone}
              onChange={(e) => setPrClone(e.target.value)}
              rows={2}
              placeholder="Clone URLs (one per line)"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                value={prBranch}
                onChange={(e) => setPrBranch(e.target.value)}
                placeholder="Branch name (optional)"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <input
                value={prLabels}
                onChange={(e) => setPrLabels(e.target.value)}
                placeholder="Labels (comma separated)"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            {formError && <p className="text-xs text-red-500">{formError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setFormOpen(false)} className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground">Cancel</button>
              <button
                type="submit"
                disabled={publishing || !prSubject.trim() || !prCommit.trim() || !prClone.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
              >
                {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Publish pull request
              </button>
            </div>
          </form>
        )}

        {activeLoading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-5 h-5 animate-spin text-primary" />
          </div>
        )}

        {tab === 'issues' && !issuesLoading && (
          issueRows.length === 0 ? <p className="text-xs text-muted-foreground text-center py-8">No issues yet.</p> : (
            <div className="space-y-3">
              {issueRows.map(({ event, parsed }) => {
                const status = statusKindFor(event);
                return (
                  <div key={event.id} className="rounded-2xl border border-border bg-card p-4">
                    <div className="flex items-start gap-2 flex-wrap">
                      <Link to={`/note/${event.id}`} className="font-semibold text-sm hover:underline break-words">
                        {parsed.subject || `Issue ${event.id.slice(0, 8)}…`}
                      </Link>
                      <StatusBadge kind={status} rootKind={event.kind} />
                      <span className="ml-auto text-[10px] text-muted-foreground">{timeAgo(event.created_at)}</span>
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground line-clamp-3 whitespace-pre-wrap break-words">{parsed.content}</p>
                    <div className="mt-2 flex items-center gap-2 flex-wrap text-[11px] text-muted-foreground">
                      <AuthorName pubkey={event.pubkey} />
                      {parsed.labels.map((label) => (
                        <span key={label} className="px-1.5 py-0.5 rounded-full bg-muted">{label}</span>
                      ))}
                      <Link to={`/note/${event.id}`} className="ml-auto text-primary hover:underline">Open thread</Link>
                      {canManage(event) && (
                        <StatusControl
                          current={status}
                          rootKind={event.kind}
                          busy={statusBusy === event.id}
                          onChange={(kind) => { void handleSetStatus(event, kind); }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {tab === 'patches' && !patchesLoading && (
          patchRows.length === 0 ? <p className="text-xs text-muted-foreground text-center py-8">No patches yet.</p> : (
            <div className="space-y-3">
              {patchRows.map(({ event, parsed }) => {
                const status = statusKindFor(event);
                const subjectMatch = /^Subject:\s*(?:\[PATCH[^\]]*\]\s*)?(.+)$/m.exec(parsed.content);
                const subject = subjectMatch?.[1]?.trim() || parsed.content.split('\n')[0]?.slice(0, 100) || 'Patch';
                return (
                  <div key={event.id} className="rounded-2xl border border-border bg-card p-4">
                    <div className="flex items-start gap-2 flex-wrap">
                      <Link to={`/note/${event.id}`} className="font-semibold text-sm hover:underline break-words">{subject}</Link>
                      <StatusBadge kind={status} rootKind={event.kind} />
                      {parsed.root && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-primary/10 text-primary">root</span>}
                      {parsed.rootRevision && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600">revision</span>}
                      <span className="ml-auto text-[10px] text-muted-foreground">{timeAgo(event.created_at)}</span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-2 flex-wrap text-[11px] text-muted-foreground">
                      <AuthorName pubkey={event.pubkey} />
                      {parsed.commit && <span className="font-mono" title={parsed.commit}>commit {parsed.commit.slice(0, 10)}…</span>}
                      <span>{byteLength(parsed.content)} bytes</span>
                      {parsed.replyTo && (
                        <Link to={`/note/${parsed.replyTo}`} className="text-primary hover:underline font-mono">
                          reply to {parsed.replyTo.slice(0, 8)}…
                        </Link>
                      )}
                      <Link to={`/note/${event.id}`} className="ml-auto text-primary hover:underline">Open thread</Link>
                      {canManage(event) && (
                        <StatusControl
                          current={status}
                          rootKind={event.kind}
                          busy={statusBusy === event.id}
                          onChange={(kind) => { void handleSetStatus(event, kind); }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {tab === 'prs' && !prsLoading && (
          prRows.length === 0 ? <p className="text-xs text-muted-foreground text-center py-8">No pull requests yet.</p> : (
            <div className="space-y-3">
              {prRows.map(({ event, parsed }) => {
                const status = statusKindFor(event);
                const update = latestPrUpdates.get(event.id);
                return (
                  <div key={event.id} className="rounded-2xl border border-border bg-card p-4">
                    <div className="flex items-start gap-2 flex-wrap">
                      <Link to={`/note/${event.id}`} className="font-semibold text-sm hover:underline break-words">{parsed.subject}</Link>
                      <StatusBadge kind={status} rootKind={event.kind} />
                      <span className="ml-auto text-[10px] text-muted-foreground">{timeAgo(event.created_at)}</span>
                    </div>
                    {parsed.content && (
                      <p className="mt-1.5 text-xs text-muted-foreground line-clamp-3 whitespace-pre-wrap break-words">{parsed.content}</p>
                    )}
                    <div className="mt-2 flex items-center gap-2 flex-wrap text-[11px] text-muted-foreground">
                      <AuthorName pubkey={event.pubkey} />
                      <span className="font-mono" title={parsed.commit}>tip {parsed.commit.slice(0, 10)}…</span>
                      {parsed.branchName && <span className="font-mono">{parsed.branchName}</span>}
                      <span>{parsed.clone.length} clone {parsed.clone.length === 1 ? 'URL' : 'URLs'}</span>
                      {parsed.labels.map((label) => (
                        <span key={label} className="px-1.5 py-0.5 rounded-full bg-muted">{label}</span>
                      ))}
                      {update && (
                        <span className="font-mono text-primary/80" title={update.commit}>updated {update.commit.slice(0, 8)}…</span>
                      )}
                      <Link to={`/note/${event.id}`} className="ml-auto text-primary hover:underline">Open thread</Link>
                      {canManage(event) && (
                        <StatusControl
                          current={status}
                          rootKind={event.kind}
                          busy={statusBusy === event.id}
                          onChange={(kind) => { void handleSetStatus(event, kind); }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}
      </div>
    </div>
  );
}
