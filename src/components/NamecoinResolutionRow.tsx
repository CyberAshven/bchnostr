// Inline decentralized-name resolution status row for the search bar.
//
// Handles Namecoin (.bit, d/…, id/…), ENS (.eth), Unstoppable Domains
// (.crypto, .nft, .x, ...), and Handshake names (alice/, alice.hns, ...).
// The lookup is debounced and runs directly from the browser:
//
//   loading   → spinner + query
//   success   → profile row that links to /profile/<hex>
//   any error → compact one-line explanation
//
// The primary Nostr search continues in parallel underneath.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Globe, User } from 'lucide-react';
import { useNostrQuery } from '../hooks/useNostrQuery';
import UserBadges from './UserBadges';
import FollowButton from './FollowButton';
import {
  decentralizedProviderLabel,
  describeDecentralizedIdentifier,
  looksLikeDecentralizedIdentifier,
  resolveDecentralizedName,
  type DecentralizedResolveOutcome,
} from '../lib/decentralizedNames';

interface Props {
  /** Raw search query — the parent decides whether this looks like a name. */
  query: string;
  /** Debounce delay in ms before hitting the resolver. */
  debounceMs?: number;
}

export default function NamecoinResolutionRow({ query, debounceMs = 400 }: Props) {
  const trimmed = query.trim();
  const isDecentralized = useMemo(() => looksLikeDecentralizedIdentifier(trimmed), [trimmed]);
  const [settled, setSettled] = useState<{ query: string; result: DecentralizedResolveOutcome } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (abortRef.current) abortRef.current.abort();

    if (!isDecentralized) return;

    timerRef.current = setTimeout(() => {
      const controller = new AbortController();
      abortRef.current = controller;
      resolveDecentralizedName(trimmed, controller.signal).then((result) => {
        if (!controller.signal.aborted) setSettled({ query: trimmed, result });
      });
    }, debounceMs);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (abortRef.current) abortRef.current.abort();
    };
  }, [trimmed, isDecentralized, debounceMs]);

  if (!isDecentralized) return null;

  const kind = describeDecentralizedIdentifier(trimmed);
  const loading = settled?.query !== trimmed;
  const state = loading
    ? { loading: true, result: null }
    : { loading: false, result: settled?.result ?? null };

  return (
    <div className="border-b border-border">
      <div className="px-4 py-2 bg-primary/5 border-b border-border flex items-center gap-1.5">
        <Globe className="w-3 h-3 text-primary" />
        <p className="text-xs text-primary font-medium">{kind}</p>
      </div>
      <Body state={state} query={trimmed} />
    </div>
  );
}

function Body({
  state,
  query,
}: {
  state: { loading: boolean; result: DecentralizedResolveOutcome | null };
  query: string;
}) {
  if (state.loading) {
    return (
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
          <div className="w-5 h-5 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate">{query}</p>
          <p className="text-xs text-muted-foreground">Resolving via {decentralizedProviderLabel(query)}…</p>
        </div>
      </div>
    );
  }

  const r = state.result;
  if (!r) return null;

  if (r.status === 'success') return <ResolvedProfile result={r} />;

  const msg = errorMessage(r);
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center shrink-0">
        <User className="w-5 h-5 text-muted-foreground/60" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium truncate">{query}</p>
        <p className="text-xs text-muted-foreground">{msg}</p>
      </div>
    </div>
  );
}

function errorMessage(r: DecentralizedResolveOutcome): string {
  if (r.status === 'not-a-decentralized-name') return 'Name lookup failed';
  if (r.status === 'success') return '';
  const label = r.providerLabel;
  switch (r.status) {
    case 'name-not-found': return `No ${label} record for ${r.name}`;
    case 'name-expired': return `${label} record ${r.name} has expired`;
    case 'no-nostr-field': return r.localPart && r.localPart !== '_'
      ? `${r.name} has no nostr entry for ${r.localPart}`
      : `${r.name} has no nostr field`;
    case 'malformed-record': return `${r.name} record is malformed`;
    case 'servers-unreachable': return `${label} lookup failed (${r.message || 'servers unreachable'})`;
    case 'timeout': return `${label} lookup timed out`;
    case 'network-error': return `${label} lookup failed (${r.message})`;
    default: return `${label} lookup failed`;
  }
}

function ResolvedProfile({
  result,
}: {
  result: Extract<DecentralizedResolveOutcome, { status: 'success' }>;
}) {
  const { pubkey, name, localPart, relays } = result;

  // Fetch the resolved user's kind:0 metadata so we can show avatar + name.
  const { events } = useNostrQuery({
    filters: [{ kinds: [0], authors: [pubkey], limit: 1 }],
    enabled: true,
  });

  let displayName: string | null = null;
  let picture: string | null = null;
  let about: string | null = null;
  let nip05: string | null = null;
  if (events[0]?.content) {
    try {
      const p = JSON.parse(events[0].content) as Record<string, unknown>;
      displayName = typeof p.display_name === 'string' ? p.display_name : typeof p.name === 'string' ? p.name : null;
      picture = typeof p.picture === 'string' ? p.picture : null;
      about = typeof p.about === 'string' ? p.about : null;
      nip05 = typeof p.nip05 === 'string' ? p.nip05 : null;
    } catch { /* ignore malformed profile */ }
  }

  const nameLabel = result.displayName ?? (
    localPart && localPart !== '_'
      ? `${localPart}@${name.replace(/^d\//, '')}.bit`
      : name
  );

  return (
    <div className="flex items-center gap-3 px-4 py-3 hover:bg-muted/50 transition-colors">
      <Link to={`/profile/${pubkey}`} className="shrink-0">
        {picture ? (
          <img src={picture} alt="" className="w-12 h-12 rounded-full object-cover" />
        ) : (
          <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
            <User className="w-6 h-6 text-primary/60" />
          </div>
        )}
      </Link>
      <Link to={`/profile/${pubkey}`} className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <p className="font-semibold text-sm truncate">
            {displayName || `${pubkey.slice(0, 12)}…${pubkey.slice(-8)}`}
          </p>
          <UserBadges pubkey={pubkey} size="sm" />
        </div>
        <p className="text-xs text-primary truncate" title={nameLabel}>
          🔐 {nameLabel}
        </p>
        {(nip05 || about) && (
          <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
            {nip05 || about}
          </p>
        )}
        {relays.length > 0 && (
          <p className="text-[10px] text-muted-foreground/70 mt-0.5 truncate">
            Relays: {relays.length} advertised
          </p>
        )}
      </Link>
      <FollowButton pubkey={pubkey} size="md" />
    </div>
  );
}
