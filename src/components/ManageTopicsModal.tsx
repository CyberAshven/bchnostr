import { useState, useMemo, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Hash, X, Plus, Check, Search, VolumeX, Volume2 } from 'lucide-react';
import { useSubscribedTopics } from '../hooks/useSubscribedTopics';
import { SUGGESTED_TOPICS, normalizeTopic, isValidTopic } from '../lib/subscribedTopics';

interface ManageTopicsModalProps {
  onClose: () => void;
}

/**
 * Manage Subscribed Topics.
 *
 * Search/add any Nostr hashtag, one-tap subscribe/unsubscribe from a set
 * of BCH-focused suggestions, review current subscriptions, and mute a
 * topic to hide it without unsubscribing.
 */
export default function ManageTopicsModal({ onClose }: ManageTopicsModalProps) {
  const { topics, mutedTopics, subscribe, unsubscribe, isSubscribed, mute, unmute, isMuted } = useSubscribedTopics();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const normalizedQuery = normalizeTopic(query);
  const canAdd = isValidTopic(query) && !isSubscribed(normalizedQuery);

  // Suggestions not already subscribed, plus a live match for the query.
  const suggestions = useMemo(() => {
    const base = SUGGESTED_TOPICS.filter(t => !topics.includes(t));
    if (normalizedQuery) {
      return base.filter(t => t.includes(normalizedQuery));
    }
    return base;
  }, [topics, normalizedQuery]);

  const handleAdd = () => {
    if (!canAdd) return;
    subscribe(normalizedQuery);
    setQuery('');
    inputRef.current?.focus();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-popover border border-border shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3 shrink-0">
          <h2 className="font-bold text-base flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-primary to-emerald-600 flex items-center justify-center">
              <Hash className="w-4 h-4 text-white" />
            </div>
            Subscribed Topics
          </h2>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pb-5 overflow-y-auto">
          <p className="text-xs text-muted-foreground mb-3 leading-relaxed">
            Follow hashtags to discover posts from across the whole Nostr network — not just BCH Nostr.
            Topics use standard Nostr <code className="text-[11px] px-1 rounded bg-muted">t</code> tags.
          </p>

          {/* Search / add box */}
          <div className="flex items-center gap-2 mb-1">
            <div className="flex-1 flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-background focus-within:border-primary transition-colors">
              <Search className="w-4 h-4 text-muted-foreground shrink-0" />
              <span className="text-muted-foreground text-sm">#</span>
              <input
                ref={inputRef}
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAdd(); } }}
                placeholder="Search or add a topic"
                className="flex-1 bg-transparent outline-none text-sm min-w-0"
                maxLength={60}
              />
            </div>
            <button
              onClick={handleAdd}
              disabled={!canAdd}
              className="shrink-0 flex items-center gap-1 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <Plus className="w-4 h-4" /> Subscribe
            </button>
          </div>
          {normalizedQuery && query !== normalizedQuery && (
            <p className="text-[11px] text-muted-foreground mb-2">Will subscribe to <strong>#{normalizedQuery}</strong></p>
          )}

          {/* Current subscriptions */}
          {topics.length > 0 && (
            <div className="mt-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground/60 mb-2">
                Subscribed ({topics.length})
              </p>
              <div className="space-y-1.5">
                {topics.map(t => {
                  const muted = isMuted(t);
                  return (
                    <div key={t} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-muted/40">
                      <Hash className="w-3.5 h-3.5 text-primary shrink-0" />
                      <span className={`text-sm font-medium flex-1 truncate ${muted ? 'line-through text-muted-foreground' : ''}`}>
                        {t}
                      </span>
                      <button
                        onClick={() => (muted ? unmute(t) : mute(t))}
                        className="p-1.5 rounded-md hover:bg-background text-muted-foreground hover:text-foreground transition-colors"
                        title={muted ? 'Unmute topic' : 'Mute topic (hide from feed without unsubscribing)'}
                      >
                        {muted ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        onClick={() => unsubscribe(t)}
                        className="px-2 py-1 rounded-md text-xs font-medium text-red-500 hover:bg-red-500/10 transition-colors"
                      >
                        Unsubscribe
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Suggestions */}
          {suggestions.length > 0 && (
            <div className="mt-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground/60 mb-2">
                {normalizedQuery ? 'Matching suggestions' : 'Popular BCH topics'}
              </p>
              <div className="flex flex-wrap gap-2">
                {suggestions.map(t => (
                  <button
                    key={t}
                    onClick={() => subscribe(t)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-full border border-border text-sm hover:border-primary hover:bg-primary/5 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-primary" /> {t}
                  </button>
                ))}
              </div>
            </div>
          )}

          {topics.length === 0 && (
            <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground px-1">
              <Check className="w-3.5 h-3.5 shrink-0" />
              Subscribe to a few topics above to build your feed.
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
