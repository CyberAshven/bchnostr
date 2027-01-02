import { Bot } from 'lucide-react';

export default function BotBadge({
  size = 'sm',
  className = '',
}: {
  size?: 'sm' | 'md';
  className?: string;
}) {
  const sizing = size === 'md' ? 'text-[10px] px-1.5 py-0.5' : 'text-[9px] px-1 py-0.5';
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-full border border-slate-500/20 bg-slate-500/10 font-medium text-slate-600 dark:text-slate-300 shrink-0 ${sizing} ${className}`}
      title="Automated or bot account"
    >
      <Bot className="w-2.5 h-2.5" /> Bot
    </span>
  );
}
