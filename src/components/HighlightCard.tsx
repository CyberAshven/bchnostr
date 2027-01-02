import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Highlighter, ExternalLink } from 'lucide-react';
import { parseHighlight, highlightSourceLabel } from '../lib/nip84';

export default function HighlightCard({ content, tags }: { content: string; tags?: string[][] }) {
  const highlight = useMemo(
    () => parseHighlight({ kind: 9802, content, tags: tags || [] }),
    [content, tags],
  );
  if (!highlight) {
    return <p className="text-sm whitespace-pre-wrap break-words">{content}</p>;
  }
  const sourceLink = highlight.source.eventId
    ? `/note/${highlight.source.eventId}`
    : highlight.source.url || '';
  return (
    <div className="rounded-xl border-l-4 border-primary bg-primary/5 pl-3 pr-3 py-2 my-1">
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-primary mb-1">
        <Highlighter className="w-3.5 h-3.5" /> Highlight
      </div>
      {highlight.context && (
        <p className="text-[11px] text-muted-foreground italic mb-1 break-words">{highlight.context}</p>
      )}
      <blockquote className="text-sm leading-relaxed whitespace-pre-wrap break-words border-l-2 border-primary/40 pl-2">
        {highlight.content}
      </blockquote>
      {highlight.comment && (
        <p className="text-sm mt-2 whitespace-pre-wrap break-words">{highlight.comment}</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
        <span className="truncate">Source: {highlightSourceLabel(highlight.source)}</span>
        {sourceLink && (
          sourceLink.startsWith('/') ? (
            <Link to={sourceLink} className="text-primary hover:underline inline-flex items-center gap-1">
              Open source <ExternalLink className="w-3 h-3" />
            </Link>
          ) : /^https?:\/\//i.test(sourceLink) ? (
            <a href={sourceLink} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-1">
              Open source <ExternalLink className="w-3 h-3" />
            </a>
          ) : null
        )}
      </div>
    </div>
  );
}
