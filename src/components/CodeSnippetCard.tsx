import React, { useMemo, useState } from 'react';
import { Check, Code2, Copy } from 'lucide-react';
import { parseCodeSnippet } from '../lib/nipC0';

export default function CodeSnippetCard({ content, tags }: { content: string; tags?: string[][] }) {
  const [copied, setCopied] = useState(false);
  const snippet = useMemo(
    () => parseCodeSnippet({ kind: 1337, content, tags: tags || [] }),
    [content, tags],
  );
  const code = snippet?.code ?? content;
  const label = snippet?.name || (snippet?.extension ? `snippet.${snippet.extension}` : 'snippet');

  const copy = () => {
    navigator.clipboard.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="rounded-xl border border-border bg-muted/30 overflow-hidden my-1">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-muted/40">
        <Code2 className="w-4 h-4 text-primary shrink-0" />
        <span className="text-xs font-semibold truncate">{label}</span>
        {snippet?.language && (
          <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-mono shrink-0">
            {snippet.language}
          </span>
        )}
        {snippet?.runtime && <span className="text-[10px] text-muted-foreground truncate">{snippet.runtime}</span>}
        <button type="button" onClick={copy} className="ml-auto p-1 rounded hover:bg-muted text-muted-foreground" title="Copy code">
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
      </div>
      {snippet?.description && (
        <p className="px-3 py-2 text-xs text-muted-foreground border-b border-border whitespace-pre-wrap break-words">
          {snippet.description}
        </p>
      )}
      <pre className="p-3 overflow-x-auto text-xs font-mono leading-relaxed bg-background">
        <code>{code}</code>
      </pre>
      {snippet && (snippet.licenses.length > 0 || snippet.dependencies.length > 0) && (
        <div className="px-3 py-2 border-t border-border flex flex-wrap gap-2 text-[10px] text-muted-foreground">
          {snippet.licenses.map((license) => (
            <span key={license}>License: {license}</span>
          ))}
          {snippet.dependencies.map((dep) => (
            <span key={dep}>Dep: {dep}</span>
          ))}
        </div>
      )}
    </div>
  );
}
