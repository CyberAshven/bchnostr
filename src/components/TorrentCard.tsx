import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, ExternalLink, FileText, Magnet } from 'lucide-react';
import { externalIdUrl, parseTorrentEvent } from '../lib/nip35';

function formatSize(bytes?: number): string {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export default function TorrentCard({ event }: { event: { kind?: number; content?: string; tags?: unknown } }) {
  const torrent = useMemo(() => parseTorrentEvent(event), [event]);
  const [copied, setCopied] = useState(false);
  if (!torrent) {
    return <p className="text-xs text-muted-foreground">Invalid torrent metadata</p>;
  }
  const copyMagnet = async () => {
    try {
      await navigator.clipboard.writeText(torrent.magnet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard may be unavailable */ }
  };
  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-muted/30 p-3" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Magnet className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold">{torrent.title}</h3>
          <p className="truncate font-mono text-[10px] text-muted-foreground">
            {torrent.infoHashVersion === 1 ? 'btih' : 'btmh'} {torrent.infoHash}
          </p>
        </div>
      </div>
      {torrent.description && (
        <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{torrent.description}</p>
      )}
      {torrent.files.length > 0 && (
        <div className="space-y-1">
          {torrent.files.slice(0, 20).map((file, index) => (
            <div key={`${file.name}-${index}`} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <FileText className="h-3 w-3 shrink-0" />
              <span className="truncate font-mono flex-1">{file.name}</span>
              {file.size !== undefined && <span className="shrink-0 tabular-nums">{formatSize(file.size)}</span>}
            </div>
          ))}
          {torrent.files.length > 20 && (
            <p className="text-[10px] text-muted-foreground">+{torrent.files.length - 20} more files</p>
          )}
        </div>
      )}
      {torrent.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {torrent.tags.map((tag) => (
            <span key={tag} className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">#{tag}</span>
          ))}
        </div>
      )}
      {torrent.trackers.length > 0 && (
        <p className="truncate text-[10px] text-muted-foreground">{torrent.trackers.length} tracker(s)</p>
      )}
      {torrent.externalIds.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {torrent.externalIds.map((external) => {
            const href = externalIdUrl(external);
            return href ? (
              <a
                key={external.raw}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
              >
                <ExternalLink className="h-3 w-3" /> {external.prefix}:{external.value}
              </a>
            ) : (
              <span key={external.raw} className="text-[10px] text-muted-foreground">{external.raw}</span>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={torrent.magnet}
          className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/90"
        >
          <Download className="h-3 w-3" /> Open magnet
        </a>
        <button
          type="button"
          onClick={copyMagnet}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy magnet'}
        </button>
      </div>
    </div>
  );
}
