import { Globe, Rss } from 'lucide-react';
import { parseProxyTag } from '../lib/nip48';

export default function BridgedBadge({
  tags,
  className = '',
}: {
  tags: readonly (readonly string[])[] | undefined;
  className?: string;
}) {
  const source = parseProxyTag(tags);
  if (!source) return null;

  const Icon = source.kind === 'rss' ? Rss : Globe;
  const classes = `no-navigate inline-flex items-center gap-0.5 rounded-full border border-sky-500/20 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-600 dark:text-sky-400 shrink-0 hover:bg-sky-500/15 ${className}`;
  const inner = (
    <>
      <Icon className="w-2.5 h-2.5 shrink-0" />
      <span>Bridged · {source.label}</span>
    </>
  );
  const title = `Source: ${source.id.slice(0, 200)}`;

  if (!source.url) {
    return <span className={classes} title={title}>{inner}</span>;
  }
  return (
    <a
      href={source.url}
      target="_blank"
      rel="noopener noreferrer"
      className={classes}
      title={title}
      onClick={(event) => event.stopPropagation()}
    >
      {inner}
    </a>
  );
}
