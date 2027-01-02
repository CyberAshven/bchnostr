import React, { useState, type ReactNode } from 'react';
import { AlertTriangle, Eye } from 'lucide-react';
import { getContentWarning } from '../lib/nip36';

interface ContentWarningGateProps {
  tags: string[][] | undefined;
  children: ReactNode;
}

/**
 * NIP-36 gate: hides sensitive content behind a click-to-reveal panel.
 * Reused wherever event content is rendered so every view respects the tag.
 */
export default function ContentWarningGate({ tags, children }: ContentWarningGateProps) {
  const warning = getContentWarning(tags);
  const [revealed, setRevealed] = useState(false);

  if (!warning) return <>{children}</>;

  if (revealed) {
    return (
      <div className="no-navigate">
        <div className="flex items-center gap-2 mb-1.5 text-[11px] text-amber-600 dark:text-amber-400">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>Content warning: {warning.reason}</span>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setRevealed(false); }}
            className="ml-auto font-medium hover:underline"
          >
            Hide
          </button>
        </div>
        {children}
      </div>
    );
  }

  return (
    <div
      className="no-navigate my-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">
            Content warning
          </p>
          <p className="text-xs text-muted-foreground mt-0.5 break-words">{warning.reason}</p>
          {warning.labels.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {warning.labels.map((label) => (
                <span key={label} className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-[10px] text-amber-700 dark:text-amber-400">
                  {label}
                </span>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setRevealed(true); }}
          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 text-white text-xs font-semibold hover:bg-amber-600 transition-colors"
        >
          <Eye className="w-3.5 h-3.5" /> Show content
        </button>
      </div>
    </div>
  );
}
