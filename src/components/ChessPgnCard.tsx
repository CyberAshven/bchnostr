import React, { useMemo, useState } from 'react';
import { Copy, Check, Crown } from 'lucide-react';
import { parsePgn } from '../lib/nip64';

export default function ChessPgnCard({ pgn }: { pgn: string }) {
  const [copied, setCopied] = useState(false);
  const parsed = useMemo(() => {
    try { return parsePgn(pgn); } catch { return null; }
  }, [pgn]);

  if (!parsed) {
    return <p className="text-sm text-muted-foreground whitespace-pre-wrap">{pgn}</p>;
  }
  const white = parsed.headers.White || 'White';
  const black = parsed.headers.Black || 'Black';
  const rows: string[] = [];
  for (let i = 0; i < parsed.moves.length; i += 2) {
    const n = Math.floor(i / 2) + 1;
    rows.push(`${n}. ${parsed.moves[i]}${parsed.moves[i + 1] ? ` ${parsed.moves[i + 1]}` : ''}`);
  }
  const resultLabel = parsed.result === '*' ? 'In progress' : parsed.result;

  const copy = () => {
    navigator.clipboard.writeText(pgn).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="rounded-xl border border-border bg-muted/30 p-3 my-1">
      <div className="flex items-center gap-2 mb-2">
        <Crown className="w-4 h-4 text-primary shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold truncate">{white} vs {black}</p>
          <p className="text-[10px] text-muted-foreground">
            NIP-64 chess · {parsed.moves.length} plies · {resultLabel}
            {parsed.headers.Event ? ` · ${parsed.headers.Event}` : ''}
          </p>
        </div>
        <button type="button" onClick={copy} className="p-1.5 rounded hover:bg-muted text-muted-foreground" title="Copy PGN">
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
      </div>
      {rows.length > 0 ? (
        <div className="font-mono text-xs bg-background rounded-lg p-2 max-h-64 overflow-auto grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-0.5">
          {rows.map((row, i) => <span key={i}>{row}</span>)}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No moves yet.</p>
      )}
    </div>
  );
}
