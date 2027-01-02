import React from 'react';
import { Info } from 'lucide-react';
import { getEventAlt } from '../lib/nip31';

/** NIP-31 fallback for event kinds without a dedicated renderer. */
export default function UnknownEventCard({ event }: {
  event: { kind: number; pubkey: string; content: string; tags?: string[][] };
}) {
  const alt = getEventAlt(event.tags);
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-1.5">
      <div className="flex items-center gap-2 text-xs font-semibold">
        <Info className="w-4 h-4 text-primary" />
        <span>Unknown event (kind {event.kind})</span>
      </div>
      {alt && <p className="text-sm whitespace-pre-wrap break-words">{alt}</p>}
      <p className="text-[11px] text-muted-foreground">
        This client does not have a dedicated view for kind {event.kind}. NIP-31 summary: {alt ? 'shown above' : 'none provided'}.
      </p>
      {event.content && (
        <details className="text-[11px] text-muted-foreground">
          <summary className="cursor-pointer">Raw content</summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px]">{event.content}</pre>
        </details>
      )}
    </div>
  );
}
