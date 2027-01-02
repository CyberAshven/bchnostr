import { Activity, ExternalLink, Music } from 'lucide-react';
import { splitCustomEmoji } from '../lib/nip30';
import { safeUrl } from '../lib/podcast';
import type { UserStatus } from '../lib/nip38';

export default function UserStatusPill({
  status,
  compact = false,
  className = '',
}: {
  status: UserStatus | null | undefined;
  compact?: boolean;
  className?: string;
}) {
  if (!status || !status.content.trim()) return null;

  const httpUrl = status.url ? safeUrl(status.url) : '';
  const parts = splitCustomEmoji(status.content, status.emojiTags);
  const Icon = status.type === 'music' ? Music : Activity;
  const colorClasses = status.type === 'music'
    ? 'border-purple-500/20 bg-purple-500/10 text-purple-600 dark:text-purple-400'
    : 'border-primary/20 bg-primary/10 text-primary';
  const classes = `inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${colorClasses} ${className}`;

  const content = (
    <span className="inline-flex min-w-0 items-center gap-1">
      <Icon className={`${compact ? 'w-2.5 h-2.5' : 'w-3 h-3'} shrink-0`} />
      <span className={`truncate ${compact ? 'max-w-[110px] sm:max-w-[170px]' : 'max-w-[260px]'}`}>
        {parts.map((part, index) => (
          part.type === 'text'
            ? <span key={index}>{part.text}</span>
            : (
              <img
                key={index}
                src={part.url}
                alt={`:${part.name}:`}
                className="mx-0.5 inline-block h-3.5 w-3.5 align-text-bottom"
                loading="lazy"
              />
            )
        ))}
      </span>
      {httpUrl && <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-70" />}
    </span>
  );

  if (httpUrl) {
    return (
      <a
        href={httpUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={status.content}
        className={`no-navigate hover:underline ${classes}`}
        onClick={(event) => event.stopPropagation()}
      >
        {content}
      </a>
    );
  }
  return <span title={status.content} className={classes}>{content}</span>;
}
