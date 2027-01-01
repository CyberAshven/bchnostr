import { useMemo, useState, useCallback } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { ShieldAlert, Shield, Flag, User, Loader2, ExternalLink, RotateCw, Ban } from 'lucide-react';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrQuery, useNostrProfile } from '../hooks/useNostrQuery';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useDisplayName } from '../hooks/useNip05Verified';
import { isOperatorPubkey } from '../lib/platform';
import {
  FLAG_KIND, FLAG_TAG, BAN_TAG, UNBAN_TAG,
  isBanned, isFlagImmune, addLocalBan, removeLocalBan,
} from '../lib/communityFlag';
import { timeAgo } from '../lib/utils';

// ── Aggregated report for a single flagged account ──────────────────
interface FlaggedAccount {
  pubkey: string;
  flaggers: Set<string>;       // unique pubkeys who flagged this account
  flaggedEventIds: Set<string>; // distinct posts/replies flagged
  sampleContent: string;       // most recent flag's note content, if any
  lastFlaggedAt: number;
}

/**
 * Operator moderation queue.
 *
 * Reads recent community spam flags (kind 7687 with the flag tag) and the
 * operator's own ban/unban events, then groups the flags by the account
 * they target so the operator can act on the worst offenders with a single
 * click. This is the escalation surface for the one-tap "Report spam"
 * flags users publish throughout the app.
 */
export default function ModerationPage() {
  const { user } = useAppContext();

  // Hard gate: only the operator may view this page.
  if (!user || !isOperatorPubkey(user.pubkey)) {
    return <Navigate to="/" replace />;
  }

  return <ModerationQueue />;
}

function ModerationQueue() {
  const since = useMemo(() => Math.floor(Date.now() / 1000) - 86400 * 30, []);

  // All community flags from the last 30 days. We also pull ban/unban
  // events (same kind) so the list reflects who's already handled.
  const { events: flagEvents, loading, refetch } = useNostrQuery({
    filters: [{ kinds: [FLAG_KIND], since, limit: 1000 }],
    enabled: true,
    allRelays: true,
  });

  const [hideBanned, setHideBanned] = useState(true);
  // Bump to force a re-render after a ban/unban mutates the local set.
  const [, setBanTick] = useState(0);
  const onBanChange = useCallback(() => setBanTick(t => t + 1), []);

  const accounts = useMemo(() => {
    const map = new Map<string, FlaggedAccount>();
    for (const ev of flagEvents) {
      if (ev.kind !== FLAG_KIND) continue;
      const tags = ev.tags || [];
      // Skip operator ban/unban bookkeeping events — they aren't reports.
      const isBanEvent = tags.some((t: string[]) => t[0] === 't' && (t[1] === BAN_TAG || t[1] === UNBAN_TAG));
      if (isBanEvent) continue;
      // A genuine spam flag targets an author via a 'p' tag.
      const isFlag = tags.some((t: string[]) => t[0] === 't' && t[1] === FLAG_TAG) || ev.content === 'spam';
      if (!isFlag) continue;

      const target = tags.find((t: string[]) => t[0] === 'p')?.[1];
      if (!target || isFlagImmune(target)) continue;
      // Ignore self-flags (an account flagging itself shouldn't count).
      if (ev.pubkey === target) continue;

      const eventId = tags.find((t: string[]) => t[0] === 'e')?.[1];

      let rec = map.get(target);
      if (!rec) {
        rec = { pubkey: target, flaggers: new Set(), flaggedEventIds: new Set(), sampleContent: '', lastFlaggedAt: 0 };
        map.set(target, rec);
      }
      rec.flaggers.add(ev.pubkey);
      if (eventId) rec.flaggedEventIds.add(eventId);
      if (ev.created_at > rec.lastFlaggedAt) {
        rec.lastFlaggedAt = ev.created_at;
        // Flag content is usually just "spam"; keep it only if descriptive.
        if (ev.content && ev.content !== 'spam') rec.sampleContent = ev.content;
      }
    }
    return [...map.values()].sort((a, b) => {
      // Most-flagged first; tie-break on most recent.
      if (b.flaggers.size !== a.flaggers.size) return b.flaggers.size - a.flaggers.size;
      return b.lastFlaggedAt - a.lastFlaggedAt;
    });
  }, [flagEvents]);

  const visible = hideBanned ? accounts.filter(a => !isBanned(a.pubkey)) : accounts;
  const pendingCount = accounts.filter(a => !isBanned(a.pubkey)).length;

  return (
    <div className="max-w-2xl mx-auto">
      {/* Header */}
      <div className="px-4 py-4 border-b border-border flex items-center gap-3 sticky top-0 bg-background/80 backdrop-blur z-10">
        <ShieldAlert className="w-6 h-6 text-red-500 shrink-0" />
        <div className="flex-1 min-w-0">
          <h1 className="text-lg font-black">Moderation</h1>
          <p className="text-xs text-muted-foreground">
            Accounts reported as spam by the community. {pendingCount} pending.
          </p>
        </div>
        <button
          onClick={refetch}
          className="p-2 rounded-full hover:bg-muted transition-colors shrink-0"
          title="Refresh"
        >
          <RotateCw className="w-4 h-4 text-muted-foreground" />
        </button>
      </div>

      {/* Controls */}
      <div className="px-4 py-2.5 border-b border-border flex items-center gap-2 text-xs">
        <label className="flex items-center gap-1.5 cursor-pointer select-none text-muted-foreground">
          <input
            type="checkbox"
            checked={hideBanned}
            onChange={e => setHideBanned(e.target.checked)}
            className="accent-red-500"
          />
          Hide already-banned
        </label>
      </div>

      {/* List */}
      {loading && accounts.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      ) : visible.length === 0 ? (
        <div className="text-center py-16 px-4">
          <Shield className="w-10 h-10 mx-auto text-muted-foreground/20 mb-2" />
          <p className="text-sm text-muted-foreground">
            {accounts.length === 0 ? 'No reports yet. The queue is clear.' : 'Nothing pending — all reported accounts are handled.'}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border">
          {visible.map(acc => (
            <FlaggedRow key={acc.pubkey} account={acc} onBanChange={onBanChange} />
          ))}
        </div>
      )}
    </div>
  );
}

function FlaggedRow({ account, onBanChange }: { account: FlaggedAccount; onBanChange: () => void }) {
  const { profile } = useNostrProfile(account.pubkey);
  const displayName = useDisplayName(account.pubkey, profile, account.pubkey.slice(0, 8) + '…');
  const { publish } = useNostrPublish();
  const [banned, setBanned] = useState(() => isBanned(account.pubkey));
  const [processing, setProcessing] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const flagCount = account.flaggers.size;
  const postCount = account.flaggedEventIds.size;

  const doBan = async () => {
    if (processing) return;
    setProcessing(true);
    try {
      await publish({
        kind: FLAG_KIND,
        content: 'Site-wide ban by operator (moderation queue)',
        tags: [['t', BAN_TAG], ['p', account.pubkey]],
        created_at: Math.floor(Date.now() / 1000),
      });
      addLocalBan(account.pubkey);
      setBanned(true);
      setConfirming(false);
      onBanChange();
    } catch (e) {
      console.error('Ban failed:', e);
    } finally {
      setProcessing(false);
    }
  };

  const doUnban = async () => {
    if (processing) return;
    setProcessing(true);
    try {
      await publish({
        kind: FLAG_KIND,
        content: 'Unbanned by operator (moderation queue)',
        tags: [['t', UNBAN_TAG], ['p', account.pubkey]],
        created_at: Math.floor(Date.now() / 1000),
      });
      removeLocalBan(account.pubkey);
      setBanned(false);
      onBanChange();
    } catch (e) {
      console.error('Unban failed:', e);
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div className="px-4 py-3 flex items-start gap-3">
      {/* Avatar */}
      <Link to={`/profile/${account.pubkey}`} className="shrink-0">
        {profile?.picture ? (
          <img src={profile.picture} alt="" className="w-10 h-10 rounded-full object-cover" />
        ) : (
          <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
            <User className="w-5 h-5 text-muted-foreground" />
          </div>
        )}
      </Link>

      {/* Body */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <Link to={`/profile/${account.pubkey}`} className="font-semibold text-sm hover:underline truncate">
            {displayName}
          </Link>
          {banned && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-red-500/15 text-red-500">
              <Ban className="w-3 h-3" /> Banned
            </span>
          )}
        </div>

        {/* Report stats */}
        <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1 text-amber-500 font-medium">
            <Flag className="w-3 h-3 fill-current" />
            {flagCount} {flagCount === 1 ? 'report' : 'reports'}
          </span>
          <span>{postCount} {postCount === 1 ? 'post' : 'posts'}</span>
          <span>· {timeAgo(account.lastFlaggedAt)}</span>
        </div>

        {account.sampleContent && (
          <p className="mt-1 text-xs text-muted-foreground/80 line-clamp-2 break-words">
            “{account.sampleContent.slice(0, 200)}”
          </p>
        )}

        <Link
          to={`/profile/${account.pubkey}`}
          className="inline-flex items-center gap-1 mt-1.5 text-[11px] text-primary hover:underline"
        >
          View profile <ExternalLink className="w-3 h-3" />
        </Link>
      </div>

      {/* Action */}
      <div className="shrink-0">
        {banned ? (
          <button
            onClick={doUnban}
            disabled={processing}
            className="flex items-center gap-1 px-3 py-1.5 rounded-full border border-red-500/30 bg-red-500/10 text-red-500 text-xs font-medium hover:bg-red-500/20 transition-colors disabled:opacity-50"
          >
            {processing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Shield className="w-3.5 h-3.5" />}
            Unban
          </button>
        ) : confirming ? (
          <div className="flex items-center gap-1">
            <button
              onClick={doBan}
              disabled={processing}
              className="px-3 py-1.5 rounded-full bg-red-500 text-white text-xs font-medium hover:bg-red-600 disabled:opacity-50 transition-colors"
            >
              {processing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Confirm'}
            </button>
            <button
              onClick={() => setConfirming(false)}
              className="px-2 py-1.5 rounded-full border border-border text-xs hover:bg-muted transition-colors"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setConfirming(true)}
            className="flex items-center gap-1 px-3 py-1.5 rounded-full bg-red-500/10 text-red-500 text-xs font-medium hover:bg-red-500/20 transition-colors"
          >
            <Ban className="w-3.5 h-3.5" /> Ban
          </button>
        )}
      </div>
    </div>
  );
}
