import { useEffect, useRef, useState } from 'react';
import { Flag, Check, Loader2 } from 'lucide-react';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { FLAG_KIND, FLAG_TAG, isFlagImmune } from '../lib/communityFlag';
import type { Event } from 'nostr-tools';

// Seconds the user has to undo before the flag "locks in" (and we stop
// offering a one-tap undo). The flag event is published immediately on
// tap regardless — undo publishes a deletion. This window just controls
// how long the inline "Undo" affordance stays visible.
const UNDO_WINDOW_MS = 6000;

interface FlagButtonProps {
  event: Pick<Event, 'id' | 'pubkey'>;
  /** Whether the current user has already flagged this event. */
  alreadyFlagged: boolean;
  /** The user's own existing flag event id, if any (needed to undo). */
  myFlagId?: string;
  /** Called after a flag or unflag is published, so the parent can refetch. */
  onChange?: () => void;
  /**
   * Visual style:
   *  - "icon": small ghost icon for action rows (replies / feed posts)
   *  - "prominent": a filled "Report spam" button for the collapsed
   *    spam-reply reveal, where we actively want the tap.
   */
  variant?: 'icon' | 'prominent';
  className?: string;
}

/**
 * One-tap spam flag with undo.
 *
 * Tapping publishes a community flag (kind 7687) immediately — no
 * confirmation dialog — and flips to a "Reported · Undo" state for a few
 * seconds. This low-friction flow is what makes community moderation
 * actually get used: the more genuine taps, the faster an account crosses
 * the shared threshold and lands in the operator's ban queue.
 *
 * Flags from you are never shown on your own posts, and the operator is
 * immune (isFlagImmune).
 */
export default function FlagButton({
  event,
  alreadyFlagged,
  myFlagId,
  onChange,
  variant = 'icon',
  className = '',
}: FlagButtonProps) {
  const { user, setShowLoginDialog } = useAppContext();
  const { publish } = useNostrPublish();

  const [flagged, setFlagged] = useState(alreadyFlagged);
  const [busy, setBusy] = useState(false);
  const [showUndo, setShowUndo] = useState(false);
  // The id of the flag we just published (so undo can delete it even
  // before a relay refetch tells us our own flag id).
  const lastFlagId = useRef<string | undefined>(myFlagId);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep local state in sync if the parent learns we'd already flagged.
  useEffect(() => {
    setFlagged(alreadyFlagged);
    if (myFlagId) lastFlagId.current = myFlagId;
  }, [alreadyFlagged, myFlagId]);

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  const isOwn = !!user && event.pubkey === user.pubkey;
  if (isFlagImmune(event.pubkey) || isOwn) return null;

  const startUndoWindow = () => {
    setShowUndo(true);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setShowUndo(false), UNDO_WINDOW_MS);
  };

  const handleFlag = async () => {
    if (!user) { setShowLoginDialog(true); return; }
    if (busy || flagged) return;
    // Optimistic — flip immediately so the tap feels instant.
    setFlagged(true);
    setBusy(true);
    startUndoWindow();
    try {
      const signed = await publish({
        kind: FLAG_KIND,
        content: 'spam',
        tags: [
          ['e', event.id],
          ['p', event.pubkey],
          ['t', FLAG_TAG],
        ],
        created_at: Math.floor(Date.now() / 1000),
      });
      // publish() returns the finalized event — remember its id for undo.
      if (signed && typeof signed === 'object' && 'id' in signed) {
        lastFlagId.current = (signed as Event).id;
      }
      onChange?.();
    } catch (e) {
      console.error('Flag failed:', e);
      setFlagged(false);
      setShowUndo(false);
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async () => {
    if (!user) return;
    const flagId = lastFlagId.current;
    setFlagged(false);
    setShowUndo(false);
    setBusy(true);
    try {
      if (flagId) {
        await publish({
          kind: 5,
          content: 'Unflagged',
          tags: [['e', flagId], ['k', String(FLAG_KIND)]],
          created_at: Math.floor(Date.now() / 1000),
        });
      }
      onChange?.();
    } catch (e) {
      console.error('Unflag failed:', e);
    } finally {
      setBusy(false);
    }
  };

  // ── Reported + undo still available ──
  if (flagged && showUndo) {
    return (
      <span className={`no-navigate flex items-center gap-1.5 text-xs text-amber-500 ${className}`}>
        <Check className="w-3.5 h-3.5" />
        <span>Reported</span>
        <span className="text-muted-foreground">·</span>
        <button
          onClick={handleUndo}
          disabled={busy}
          className="font-medium text-muted-foreground hover:text-foreground hover:underline"
        >
          Undo
        </button>
      </span>
    );
  }

  // ── Reported, undo window elapsed ──
  if (flagged) {
    return (
      <span
        className={`no-navigate flex items-center gap-1 text-xs text-amber-500 ${className}`}
        title="You reported this as spam"
      >
        <Flag className="w-3.5 h-3.5 fill-current" />
        <span className={variant === 'prominent' ? '' : 'sr-only'}>Reported</span>
      </span>
    );
  }

  // ── Prominent "Report spam" (used on collapsed spam replies) ──
  if (variant === 'prominent') {
    return (
      <button
        onClick={handleFlag}
        disabled={busy}
        className={`no-navigate inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-red-500/10 text-red-500 hover:bg-red-500/20 transition-colors ${className}`}
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Flag className="w-3.5 h-3.5" />}
        Report spam
      </button>
    );
  }

  // ── Default icon button for action rows ──
  return (
    <button
      onClick={handleFlag}
      disabled={busy}
      title="Report as spam"
      aria-label="Report as spam"
      className={`no-navigate flex items-center gap-1 px-2 py-1 rounded-full text-xs text-muted-foreground hover:text-amber-500 hover:bg-amber-500/8 transition-colors ${className}`}
    >
      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Flag className="w-3.5 h-3.5" />}
    </button>
  );
}
