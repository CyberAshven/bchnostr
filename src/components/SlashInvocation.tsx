import React from 'react';
import { Terminal } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import type { ParsedSlashInvocation } from '../lib/nipCD';

interface SlashInvocationProps {
  invocation: ParsedSlashInvocation;
}

/**
 * Visual chip for a recognized NIP-CD slash invocation. Display only —
 * commands are never executed and the original composer content is untouched.
 */
export default function SlashInvocation({ invocation }: SlashInvocationProps) {
  const { definition, qualifierPubkey, argList } = invocation;
  let qualifierLabel: string | null = null;
  if (qualifierPubkey) {
    try {
      const npub = nip19.npubEncode(qualifierPubkey);
      qualifierLabel = npub.length > 20 ? `${npub.slice(0, 12)}…${npub.slice(-6)}` : npub;
    } catch {
      qualifierLabel = `${qualifierPubkey.slice(0, 10)}…`;
    }
  }

  return (
    <span
      data-testid="slash-invocation"
      className="inline-flex flex-wrap items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-xs align-top max-w-full"
      title={definition.description}
    >
      <Terminal className="w-3.5 h-3.5 text-primary shrink-0" />
      <span className="font-mono font-semibold text-primary">/{definition.command}</span>
      {qualifierLabel && (
        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">
          @{qualifierLabel}
        </span>
      )}
      <span className="font-semibold">{definition.title}</span>
      {argList.map((arg) => (
        <span
          key={arg.name}
          className="inline-flex items-center gap-1 rounded-lg bg-background/70 border border-border/70 px-1.5 py-0.5 max-w-full"
        >
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{arg.name}</span>
          <span className={`break-words ${arg.type === 'text' ? 'whitespace-pre-wrap' : 'font-mono'}`}>
            {String(arg.value)}
          </span>
        </span>
      ))}
      <span className="sr-only">{definition.description}</span>
    </span>
  );
}
