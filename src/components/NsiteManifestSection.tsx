import React, { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, Globe, Loader2 } from 'lucide-react';
import { useNostrQuery } from '../hooks/useNostrQuery';
import {
  NSITE_NAMED_KIND,
  NSITE_ROOT_KIND,
  NSITE_SNAPSHOT_KIND,
  nsiteUrlForManifest,
  parseNsiteManifest,
  type NsiteManifest,
} from '../lib/nip5A';

// The app's existing nsite deployment config lists nsite.lol as the gateway.
const GATEWAY_HOST = 'nsite.lol';

function manifestLabel(manifest: NsiteManifest): string {
  if (manifest.kind === NSITE_ROOT_KIND) return 'Root site';
  if (manifest.kind === NSITE_NAMED_KIND) return `Named site: ${manifest.identifier ?? ''}`;
  return 'Snapshot';
}

export default function NsiteManifestSection({ pubkey }: { pubkey?: string | null }) {
  const normalizedPubkey = pubkey && /^[0-9a-f]{64}$/i.test(pubkey) ? pubkey.toLowerCase() : null;
  const enabled = Boolean(normalizedPubkey);
  const { events, loading } = useNostrQuery({
    filters: normalizedPubkey ? [{
      kinds: [NSITE_ROOT_KIND, NSITE_NAMED_KIND, NSITE_SNAPSHOT_KIND],
      authors: [normalizedPubkey],
      limit: 100,
    }] : [],
    enabled,
  });
  const [copied, setCopied] = useState<string | null>(null);

  const manifests = useMemo(() => {
    if (!normalizedPubkey) return [];
    const parsed: NsiteManifest[] = [];
    const seen = new Set<string>();
    for (const event of events) {
      if (typeof event.pubkey !== 'string' || event.pubkey.toLowerCase() !== normalizedPubkey) continue;
      const manifest = parseNsiteManifest(event);
      if (!manifest || manifest.pubkey !== normalizedPubkey) continue;
      const key = `${manifest.kind}:${manifest.identifier ?? ''}:${manifest.id ?? manifest.aggregateHash}`;
      if (seen.has(key)) continue;
      seen.add(key);
      parsed.push(manifest);
    }
    return parsed.sort((a, b) => b.createdAt - a.createdAt);
  }, [events, normalizedPubkey]);

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((current) => current === key ? null : current), 1500);
    } catch {
      // Clipboard API may be unavailable; values remain visible for manual copy.
    }
  };

  return (
    <div className="border-t border-border pt-5 space-y-3">
      <div>
        <h3 className="text-sm font-semibold flex items-center gap-1.5">
          <Globe className="w-4 h-4 text-primary" /> Nsites (NIP-5A)
        </h3>
        <p className="text-xs text-muted-foreground mt-0.5">
          Read-only list of your kind 15128 root, 35128 named and 5128 snapshot manifests.
          Manifest tags are validated before display; blobs are never fetched here.
        </p>
      </div>

      {!normalizedPubkey ? (
        <p className="text-xs text-muted-foreground rounded-lg bg-muted/40 p-3">Log in to see your nsites.</p>
      ) : loading && manifests.length === 0 ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground rounded-lg bg-muted/40 p-3">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading your nsite manifests...
        </p>
      ) : manifests.length === 0 ? (
        <p className="text-xs text-muted-foreground rounded-lg bg-muted/40 p-3">
          No valid NIP-5A manifests found for your account yet.
        </p>
      ) : (
        <div className="space-y-2">
          {manifests.map((manifest) => {
            const key = `${manifest.kind}:${manifest.identifier ?? ''}:${manifest.id ?? manifest.aggregateHash}`;
            const url = nsiteUrlForManifest(manifest, GATEWAY_HOST);
            return (
              <div key={key} className="rounded-xl border border-border bg-muted/30 p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold truncate">
                      {manifest.title || manifestLabel(manifest)}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {manifestLabel(manifest)} &middot; {manifest.paths.length} file{manifest.paths.length === 1 ? '' : 's'}
                      {manifest.declaredAggregateHash ? ' &middot; x verified' : ''}
                    </p>
                  </div>
                  <span className="text-[10px] font-mono bg-muted px-1.5 py-0.5 rounded shrink-0">
                    {manifest.kind}
                  </span>
                </div>
                {manifest.description && (
                  <p className="text-[11px] text-muted-foreground whitespace-pre-wrap break-words">
                    {manifest.description}
                  </p>
                )}
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[10px] text-muted-foreground shrink-0">Aggregate</span>
                  <code className="text-[10px] font-mono truncate flex-1 min-w-0" title={manifest.aggregateHash}>
                    {manifest.aggregateHash}
                  </code>
                  <button
                    type="button"
                    onClick={() => { void copy(manifest.aggregateHash, `${key}:hash`); }}
                    title="Copy aggregate hash"
                    className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground shrink-0"
                  >
                    {copied === `${key}:hash` ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                  </button>
                </div>
                {url ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={url}
                      aria-label={`Open ${manifest.title || manifestLabel(manifest)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline break-all"
                    >
                      {url} <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                    <button
                      type="button"
                      onClick={() => { void copy(url, `${key}:url`); }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border text-[10px] font-medium hover:bg-muted shrink-0"
                    >
                      {copied === `${key}:url` ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      {copied === `${key}:url` ? 'Copied' : 'Copy link'}
                    </button>
                  </div>
                ) : (
                  <p className="text-[10px] text-muted-foreground">No canonical host URL (missing author or identifier).</p>
                )}
                {manifest.servers.length > 0 && (
                  <p className="text-[10px] text-muted-foreground break-all">
                    Blossom hints: {manifest.servers.slice(0, 2).join(', ')}
                    {manifest.servers.length > 2 ? ` +${manifest.servers.length - 2}` : ''}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
