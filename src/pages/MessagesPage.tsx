import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { MessageCircle, Send, ArrowLeft, User, Lock, RefreshCw, Plus, X, Camera, Loader2, Film, Play, Trash2, AlertTriangle, Shield, Check, Inbox, Reply, Pencil, Download, FileText, Eye } from 'lucide-react';
import { nip19, type Event, type UnsignedEvent } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrQuery, useNostrProfile } from '../hooks/useNostrQuery';
import { useDisplayName } from '../hooks/useNip05Verified';
import VerifiedBadge from '../components/VerifiedBadge';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useFollows } from '../hooks/useFollows';
import { timeAgo } from '../lib/utils';
import { NIP17_DISCOVERY_RELAYS, nip17ConversationPeer } from '../lib/nip17';
import { openDmInbox, type DmMessage, type DmReaction, type DmReadReceipt } from '../lib/nip17Inbox';
import {
  getActiveNip44Signer,
  publishOwnDmRelayList,
  sendNip17Deletion,
  sendNip17DirectMessage,
  sendNip17FileMessage,
  sendNip17Reaction,
  sendNip17ReadReceipts,
} from '../lib/nip17Relay';
import { decryptKind15File, parseKind15FileRumor, type Nip17FileInfo } from '../lib/nip17Media';
import type { Rumor } from '../lib/giftwrap';

interface WindowDmSigner {
  getPublicKey?: () => Promise<string>;
  signEvent?: (event: UnsignedEvent & { id?: string }) => Promise<Event>;
  nip04?: { decrypt?: (senderPubkey: string, ciphertext: string) => Promise<string> };
  nip44?: {
    encrypt?: (recipientPubkey: string, plaintext: string) => Promise<string>;
    decrypt?: (senderPubkey: string, ciphertext: string) => Promise<string>;
  };
}

function getWindowDmSigner(): WindowDmSigner | undefined {
  return (window as unknown as { nostr?: WindowDmSigner }).nostr;
}

const DM_RELAY_LIST_PUBLISHED_KEY = 'bchnostr:dm-relay-list-published';
const DM_RECEIPTS_SENT_KEY = 'bchnostr:dm-read-receipts-sent';

function getSentReadReceiptIds(): Set<string> {
  try {
    const raw = localStorage.getItem(DM_RECEIPTS_SENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : []);
  } catch { return new Set(); }
}

function persistSentReadReceiptIds(ids: Set<string>) {
  try {
    const recent = [...ids].slice(-5000);
    localStorage.setItem(DM_RECEIPTS_SENT_KEY, JSON.stringify(recent));
  } catch {}
}

function dmMessageFromRumor(
  rumor: Rumor,
  peer: string,
  file?: Nip17FileInfo | null,
): DmMessage {
  const tags = Array.isArray(rumor.tags) ? rumor.tags : [];
  const tag = (name: string) => {
    const found = tags.find((t) => Array.isArray(t) && t[0] === name);
    return found && typeof found[1] === 'string' ? found[1] : undefined;
  };
  const replyTo = tag('e');
  const hasSubject = tags.some((t) => Array.isArray(t) && t[0] === 'subject');
  let resolvedFile = file ?? null;
  if (!resolvedFile && rumor.kind === 15) {
    resolvedFile = parseKind15FileRumor(rumor);
  }
  return {
    id: rumor.id,
    eventId: rumor.id,
    from: rumor.pubkey.toLowerCase(),
    peer,
    content: rumor.content,
    created_at: rumor.created_at,
    legacy: false,
    kind: rumor.kind,
    decrypted: true,
    ...(replyTo ? { replyTo } : {}),
    ...(hasSubject ? { subject: tag('subject') ?? '' } : {}),
    ...(resolvedFile ? { file: resolvedFile } : {}),
  };
}

// ── Per-conversation last-read tracking ───────────────────────────
// Tracks the timestamp of the last message the user has seen in each
// conversation, so we can show unread indicators per-conversation.
const DM_CONVO_READ_KEY = 'bchnostr:dm-convo-read';

function getConvoReadTimes(): Record<string, number> {
  try {
    const raw = localStorage.getItem(DM_CONVO_READ_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

function markConvoRead(pubkey: string) {
  try {
    const times = getConvoReadTimes();
    times[pubkey] = Math.floor(Date.now() / 1000);
    localStorage.setItem(DM_CONVO_READ_KEY, JSON.stringify(times));
  } catch {}
}

function getConvoReadTime(pubkey: string): number {
  return getConvoReadTimes()[pubkey] || 0;
}

// ── Local deletion tracking ──────────────────────────────────────
// Persists deleted message IDs in localStorage so they stay hidden
// across sessions, even if relays don't honor the NIP-09 delete.
const DELETED_DMS_KEY = 'bchnostr:deleted-dms';

function getDeletedDMs(): Set<string> {
  try {
    const raw = localStorage.getItem(DELETED_DMS_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch { return new Set(); }
}

function markDMDeleted(eventId: string) {
  try {
    const set = getDeletedDMs();
    set.add(eventId);
    localStorage.setItem(DELETED_DMS_KEY, JSON.stringify([...set]));
  } catch {}
}

// ── Accepted DM requests tracking ────────────────────────────────
// When a user accepts a message request from someone they don't
// follow, we persist that decision so it stays accepted.
const ACCEPTED_REQUESTS_KEY = 'bchnostr:accepted-dm-requests';

function getAcceptedRequests(): Set<string> {
  try {
    const raw = localStorage.getItem(ACCEPTED_REQUESTS_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch { return new Set(); }
}

function acceptRequest(pubkey: string) {
  try {
    const set = getAcceptedRequests();
    set.add(pubkey);
    localStorage.setItem(ACCEPTED_REQUESTS_KEY, JSON.stringify([...set]));
  } catch {}
}

function declineRequest(pubkey: string) {
  // We just track declined in the same way — using a separate key
  // so the user doesn't see the request again
  try {
    const set = getAcceptedRequests();
    // We use a "declined:" prefix to differentiate
    set.add('declined:' + pubkey);
    localStorage.setItem(ACCEPTED_REQUESTS_KEY, JSON.stringify([...set]));
  } catch {}
}

function isRequestAccepted(pubkey: string): boolean {
  return getAcceptedRequests().has(pubkey);
}

function isRequestDeclined(pubkey: string): boolean {
  return getAcceptedRequests().has('declined:' + pubkey);
}

type DMTab = 'primary' | 'requests';

export default function MessagesPage() {
  const { user } = useAppContext();
  const [searchParams] = useSearchParams();
  const [selectedPubkey, setSelectedPubkey] = useState((searchParams.get('to') || '').toLowerCase());
  const [showNewDM, setShowNewDM] = useState(false);
  const [newDMInput, setNewDMInput] = useState('');
  const [newDMError, setNewDMError] = useState('');
  const [dmTab, setDmTab] = useState<DMTab>('primary');
  const [acceptedSet, setAcceptedSet] = useState<Set<string>>(() => getAcceptedRequests());
  const { follows } = useFollows(user?.pubkey);
  const followSet = useMemo(() => new Set(follows), [follows]);
  const [convoReadTimes, setConvoReadTimes] = useState<Record<string, number>>(() => getConvoReadTimes());
  const [dmMessages, setDmMessages] = useState<DmMessage[]>([]);
  const [dmReactions, setDmReactions] = useState<DmReaction[]>([]);
  const [dmReadReceipts, setDmReadReceipts] = useState<DmReadReceipt[]>([]);
  const [decrypting, setDecrypting] = useState(false);
  const [decryptError, setDecryptError] = useState<string | null>(null);
  const [decryptAttempt, setDecryptAttempt] = useState(0);
  const legacyCache = useRef(new Map<string, DmMessage>());
  const wrapRumorCache = useRef(new Map<string, Rumor>());

  // Old kind 4 messages stay readable; new 1:1 messages are NIP-17 wraps.
  const [since] = useState(() => Math.floor(Date.now() / 1000) - 86400 * 90);
  const { events: legacyDmEvents, refetch: refetchLegacy } = useNostrQuery({
    filters: user ? [
      { kinds: [4], authors: [user.pubkey], limit: 500, since },
      { kinds: [4], '#p': [user.pubkey], limit: 500, since },
    ] : [],
    enabled: !!user,
    allRelays: true,
  });
  const { events: giftWrapEvents, refetch: refetchWraps } = useNostrQuery({
    filters: user ? [
      { kinds: [1059], '#p': [user.pubkey], limit: 500 },
      { kinds: [1059], authors: [user.pubkey], limit: 200 },
    ] : [],
    enabled: !!user,
    allRelays: true,
    extraRelays: [...NIP17_DISCOVERY_RELAYS],
  });
  const refetch = useCallback(() => {
    refetchLegacy();
    refetchWraps();
    setDecryptAttempt(a => a + 1);
  }, [refetchLegacy, refetchWraps]);

  // Publish the user's kind 10050 DM relay list (once per week or account change).
  useEffect(() => {
    const userPubkey = user?.pubkey;
    if (!userPubkey) return;
    const signer = getActiveNip44Signer();
    if (!signer) return;
    try {
      const saved = JSON.parse(localStorage.getItem(DM_RELAY_LIST_PUBLISHED_KEY) || 'null') as
        { pubkey?: string; ts?: number } | null;
      if (
        saved
        && saved.pubkey === userPubkey
        && saved.ts
        && Date.now() - saved.ts < 7 * 86400 * 1000
      ) {
        return;
      }
    } catch {
      /* ignore malformed local preference */
    }
    let cancelled = false;
    void publishOwnDmRelayList(signer).then(() => {
      if (cancelled) return;
      try {
        localStorage.setItem(
          DM_RELAY_LIST_PUBLISHED_KEY,
          JSON.stringify({ pubkey: userPubkey, ts: Date.now() }),
        );
      } catch {
        /* ignore storage errors */
      }
    }).catch(() => {
      /* best effort; sending still includes discovery and recipient relays */
    });
    return () => { cancelled = true; };
  }, [user?.pubkey]);

  // Decrypt legacy kind 4 messages and open NIP-17 gift wraps in one pass.
  useEffect(() => {
    const userPubkey = user?.pubkey;
    if (!userPubkey) return;
    let cancelled = false;
    const myPubkey = userPubkey.toLowerCase();
    const run = async () => {
      setDecrypting(true);
      setDecryptError(null);
      const result = await openDmInbox({
        legacyEvents: legacyDmEvents,
        giftWrapEvents,
        myPubkey,
        signer: getWindowDmSigner(),
        cache: { legacy: legacyCache.current, wraps: wrapRumorCache.current },
      });
      if (cancelled) return;
      setDmMessages(result.messages);
      setDmReactions(result.reactions);
      setDmReadReceipts(result.readReceipts);
      if (result.error) {
        setDecryptError(result.error);
      } else if (result.legacyFailures > 0) {
        setDecryptError('Some old kind 4 messages could not be decrypted. Retry.');
      } else {
        setDecryptError(null);
      }
      setDecrypting(false);
    };
    void run();
    return () => { cancelled = true; };
  }, [legacyDmEvents, giftWrapEvents, user?.pubkey, decryptAttempt]);

  const handleStartDM = () => {
    setNewDMError('');
    const input = newDMInput.trim();
    if (!input) return;
    try {
      let pubkey = input;
      if (input.startsWith('npub1')) {
        const decoded = nip19.decode(input);
        if (decoded.type !== 'npub') throw new Error('Invalid npub');
        pubkey = decoded.data as string;
      } else if (input.startsWith('nprofile1')) {
        const decoded = nip19.decode(input);
        if (decoded.type !== 'nprofile') throw new Error('Invalid nprofile');
        pubkey = decoded.data.pubkey;
      }
      // Validate hex pubkey
      if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error('Invalid pubkey format');
      pubkey = pubkey.toLowerCase();
      if (pubkey === user?.pubkey) throw new Error("You can't message yourself");
      setSelectedPubkey(pubkey);
      setShowNewDM(false);
      setNewDMInput('');
      handleMarkConvoRead(pubkey);
    } catch (e) {
      setNewDMError(e instanceof Error ? e.message : 'Invalid input');
    }
  };

  // Build conversation list from decrypted NIP-17 rumors and legacy kind 4 messages.
  const conversations = useMemo(() => {
    if (!user) return [];
    const peers = new Set<string>();
    for (const message of dmMessages) {
      if (message.peer && message.peer !== user.pubkey) peers.add(message.peer);
    }
    if (selectedPubkey && selectedPubkey !== user.pubkey) peers.add(selectedPubkey);
    return [...peers];
  }, [dmMessages, user, selectedPubkey]);

  // Split conversations into primary (followed / accepted / I messaged them first)
  // and requests (strangers who messaged me, not yet accepted)
  const { primaryConvos, requestConvos } = useMemo(() => {
    if (!user) return { primaryConvos: [], requestConvos: [] };
    const primary: string[] = [];
    const requests: string[] = [];

    for (const pubkey of conversations) {
      // Always primary: people I follow, or requests I've accepted
      if (followSet.has(pubkey) || acceptedSet.has(pubkey)) {
        primary.push(pubkey);
        continue;
      }

      // Check if I initiated the conversation (I sent the first message)
      const myMessagesToThem = dmMessages.filter(
        message => message.peer === pubkey && message.from === user.pubkey
      );
      const theirMessagesToMe = dmMessages.filter(
        message => message.peer === pubkey && message.from !== user.pubkey
      );

      if (myMessagesToThem.length > 0 && (theirMessagesToMe.length === 0 ||
        myMessagesToThem[myMessagesToThem.length - 1]?.created_at <= (theirMessagesToMe[0]?.created_at ?? Infinity))) {
        // I sent the first message — treat as primary
        primary.push(pubkey);
        continue;
      }

      // Skip declined requests
      if (acceptedSet.has('declined:' + pubkey)) continue;

      // This person messaged me but I don't follow them — request
      requests.push(pubkey);
    }

    return { primaryConvos: primary, requestConvos: requests };
  }, [conversations, followSet, acceptedSet, dmMessages, user]);

  // ── Per-conversation latest message & unread tracking ──────────
  // Build a map of peer pubkey -> { latestTimestamp, latestFromOther, unreadCount }
  const convoMeta = useMemo(() => {
    if (!user) return new Map<string, { latestTimestamp: number; unreadCount: number }>();
    const map = new Map<string, { latestTimestamp: number; unreadCount: number }>();

    for (const pubkey of conversations) {
      const readTime = convoReadTimes[pubkey] || 0;
      let latestTimestamp = 0;
      let unreadCount = 0;

      dmMessages.forEach(message => {
        if (message.peer !== pubkey) return;

        // Track the latest message in this convo (from either side)
        if (message.created_at > latestTimestamp) latestTimestamp = message.created_at;

        // Count unread: only messages FROM the other person, after last read time
        if (message.from !== user.pubkey && message.created_at > readTime) {
          unreadCount++;
        }
      });

      map.set(pubkey, { latestTimestamp, unreadCount });
    }
    return map;
  }, [conversations, dmMessages, user, convoReadTimes]);

  // Sort primary conversations: unread first (by latest time), then read by latest time
  const sortedPrimaryConvos = useMemo(() => {
    return [...primaryConvos].sort((a, b) => {
      const metaA = convoMeta.get(a);
      const metaB = convoMeta.get(b);
      const unreadA = metaA?.unreadCount || 0;
      const unreadB = metaB?.unreadCount || 0;
      // Unread conversations first
      if (unreadA > 0 && unreadB === 0) return -1;
      if (unreadA === 0 && unreadB > 0) return 1;
      // Then by latest message time (most recent first)
      return (metaB?.latestTimestamp || 0) - (metaA?.latestTimestamp || 0);
    });
  }, [primaryConvos, convoMeta]);

  // Sort request conversations by latest time
  const sortedRequestConvos = useMemo(() => {
    return [...requestConvos].sort((a, b) => {
      const metaA = convoMeta.get(a);
      const metaB = convoMeta.get(b);
      return (metaB?.latestTimestamp || 0) - (metaA?.latestTimestamp || 0);
    });
  }, [requestConvos, convoMeta]);

  // Total unread count for primary conversations
  const totalUnread = useMemo(() => {
    let count = 0;
    for (const pubkey of primaryConvos) {
      count += convoMeta.get(pubkey)?.unreadCount || 0;
    }
    return count;
  }, [primaryConvos, convoMeta]);

  // Mark a conversation as read
  const handleMarkConvoRead = useCallback((pubkey: string) => {
    markConvoRead(pubkey);
    setConvoReadTimes(prev => ({ ...prev, [pubkey]: Math.floor(Date.now() / 1000) }));
  }, []);

  const handleAcceptRequest = (pubkey: string) => {
    acceptRequest(pubkey);
    setAcceptedSet(prev => {
      const next = new Set(prev);
      next.add(pubkey);
      return next;
    });
  };

  const handleDeclineRequest = (pubkey: string) => {
    declineRequest(pubkey);
    setAcceptedSet(prev => {
      const next = new Set(prev);
      next.add('declined:' + pubkey);
      return next;
    });
    // If this was the selected conversation, deselect
    if (selectedPubkey === pubkey) setSelectedPubkey('');
  };

  const activeConvos = dmTab === 'primary' ? sortedPrimaryConvos : sortedRequestConvos;

  // Mark conversation as read when selecting it
  const handleSelectConvo = useCallback((pubkey: string) => {
    setSelectedPubkey(pubkey);
    handleMarkConvoRead(pubkey);
  }, [handleMarkConvoRead]);

  // Mark the deep-linked conversation as read when it loads
  useEffect(() => {
    if (selectedPubkey) {
      handleMarkConvoRead(selectedPubkey);
    }
  }, [selectedPubkey, handleMarkConvoRead]);

  const handleMessageSent = useCallback((rumor: Rumor, file?: Nip17FileInfo | null) => {
    if (!user) return;
    const peer = nip17ConversationPeer(rumor, user.pubkey);
    if (!peer) return;
    const message = dmMessageFromRumor(rumor, peer, file);
    setDmMessages(prev => {
      if (prev.some(m => m.id === message.id)) return prev;
      return [...prev, message].sort((a, b) => a.created_at - b.created_at);
    });
  }, [user]);

  const handleMessageEdited = useCallback((targetId: string, content: string) => {
    setDmMessages(prev => prev.map(m => (
      m.id === targetId ? { ...m, content, edited: true } : m
    )));
  }, []);

  const handleReactionSent = useCallback((reaction: DmReaction) => {
    setDmReactions(prev => [
      ...prev.filter(r => !(
        r.targetId === reaction.targetId && r.from === reaction.from && r.emoji === reaction.emoji
      )),
      reaction,
    ]);
  }, []);

  const handleReactionRemoved = useCallback((reaction: { targetId: string; from: string; emoji: string }) => {
    setDmReactions(prev => prev.filter(r => !(
      r.targetId === reaction.targetId && r.from === reaction.from && r.emoji === reaction.emoji
    )));
  }, []);

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 p-4">
        <Lock className="w-16 h-16 text-muted-foreground/30" />
        <h2 className="text-lg font-semibold">Log in to access messages</h2>
        <p className="text-sm text-muted-foreground text-center">
          Direct messages use NIP-17 gift wraps (NIP-44 encrypted). Old NIP-04 kind 4 messages stay readable and are marked as old kind.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100vh-64px)] lg:h-screen">
      {/* Conversation List */}
      <div className={`w-full md:w-80 border-r border-border flex flex-col ${selectedPubkey ? 'hidden md:flex' : 'flex'}`}>
        <div className="p-4 border-b border-border">
          <div className="flex items-center justify-between mb-1">
            <h1 className="text-lg font-bold flex items-center gap-2">
              <MessageCircle className="w-5 h-5 text-primary" /> Messages
            </h1>
            <div className="flex items-center gap-1">
              <button
                onClick={refetch}
                className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                title="Refresh messages"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              <button
                onClick={() => { setShowNewDM(v => !v); setNewDMError(''); setNewDMInput(''); }}
                className={`p-1.5 rounded-lg transition-colors ${showNewDM ? 'bg-primary/10 text-primary' : 'hover:bg-muted text-muted-foreground hover:text-foreground'}`}
                title="New message"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <Lock className="w-3 h-3" /> End-to-end encrypted
          </p>
          <Link to="/groups" className="text-[11px] text-primary hover:underline mt-1 inline-flex items-center gap-1">
            <Shield className="w-3 h-3" /> MLS groups
          </Link>

          {/* Primary / Requests tabs */}
          <div className="flex gap-1 mt-2.5 bg-muted/60 rounded-lg p-0.5">
            <button
              onClick={() => setDmTab('primary')}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                dmTab === 'primary'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <MessageCircle className="w-3 h-3" /> Primary
              {totalUnread > 0 && (
                <span className="text-[9px] font-bold bg-primary text-primary-foreground px-1.5 py-0.5 rounded-full tabular-nums">
                  {totalUnread > 9 ? '9+' : totalUnread}
                </span>
              )}
            </button>
            <button
              onClick={() => setDmTab('requests')}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                dmTab === 'requests'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Inbox className="w-3 h-3" /> Requests
              {requestConvos.length > 0 && (
                <span className="text-[9px] font-bold bg-amber-500 text-white px-1.5 py-0.5 rounded-full tabular-nums">
                  {requestConvos.length}
                </span>
              )}
            </button>
          </div>

          {/* New DM input */}
          {showNewDM && (
            <div className="mt-3 space-y-2">
              <p className="text-xs font-medium">Start a new conversation</p>
              <div className="flex gap-2">
                <input
                  autoFocus
                  value={newDMInput}
                  onChange={e => { setNewDMInput(e.target.value); setNewDMError(''); }}
                  onKeyDown={e => { if (e.key === 'Enter') handleStartDM(); }}
                  placeholder="npub1... or hex pubkey"
                  className="flex-1 bg-muted rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-muted-foreground"
                />
                <button
                  onClick={handleStartDM}
                  disabled={!newDMInput.trim()}
                  className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium disabled:opacity-50 hover:bg-primary/90"
                >
                  Go
                </button>
              </div>
              {newDMError && <p className="text-xs text-red-500">{newDMError}</p>}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto">
          {/* Requests tab info banner */}
          {dmTab === 'requests' && requestConvos.length > 0 && (
            <div className="flex items-start gap-2.5 px-4 py-3 border-b border-border bg-amber-500/5">
              <Shield className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Messages from people you don't follow. Content is hidden until you accept the request.
              </p>
            </div>
          )}

          {activeConvos.length === 0 ? (
            <div className="text-center py-12 px-4">
              {dmTab === 'primary' ? (
                <>
                  <MessageCircle className="w-10 h-10 mx-auto text-muted-foreground/30 mb-2" />
                  <p className="text-sm text-muted-foreground">No conversations yet.</p>
                  <p className="text-xs text-muted-foreground mt-1">Tap <strong>+</strong> above to start a new conversation.</p>
                </>
              ) : (
                <>
                  <Shield className="w-10 h-10 mx-auto text-muted-foreground/30 mb-2" />
                  <p className="text-sm text-muted-foreground">No message requests.</p>
                  <p className="text-xs text-muted-foreground mt-1">Messages from strangers will appear here for your review.</p>
                </>
              )}
            </div>
          ) : (
            activeConvos.map(pubkey => (
              dmTab === 'requests' ? (
                <RequestItem
                  key={pubkey}
                  pubkey={pubkey}
                  isActive={selectedPubkey === pubkey}
                  onAccept={() => handleAcceptRequest(pubkey)}
                  onDecline={() => handleDeclineRequest(pubkey)}
                  onClick={() => handleSelectConvo(pubkey)}
                />
              ) : (
                <ConversationItem
                  key={pubkey}
                  pubkey={pubkey}
                  isActive={selectedPubkey === pubkey}
                  onClick={() => handleSelectConvo(pubkey)}
                  unreadCount={convoMeta.get(pubkey)?.unreadCount || 0}
                  latestTimestamp={convoMeta.get(pubkey)?.latestTimestamp || 0}
                />
              )
            ))
          )}
        </div>
      </div>

      {/* Chat Area */}
      <div className={`flex-1 flex flex-col ${selectedPubkey ? 'flex' : 'hidden md:flex'}`}>
        {selectedPubkey ? (
          // Check if this is an unaccepted request — show gated view
          !followSet.has(selectedPubkey) && !acceptedSet.has(selectedPubkey) && requestConvos.includes(selectedPubkey) ? (
            <PendingRequestView
              peerPubkey={selectedPubkey}
              onBack={() => setSelectedPubkey('')}
              onAccept={() => handleAcceptRequest(selectedPubkey)}
              onDecline={() => handleDeclineRequest(selectedPubkey)}
            />
          ) : (
            <ChatArea
              peerPubkey={selectedPubkey}
              myPubkey={user.pubkey}
              onBack={() => setSelectedPubkey('')}
              messages={dmMessages}
              reactions={dmReactions}
              readReceipts={dmReadReceipts}
              decrypting={decrypting}
              decryptError={decryptError}
              onRetry={() => setDecryptAttempt(a => a + 1)}
              onMessageSent={handleMessageSent}
              onMessageEdited={handleMessageEdited}
              onReactionSent={handleReactionSent}
              onReactionRemoved={handleReactionRemoved}
            />
          )
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <MessageCircle className="w-16 h-16 mx-auto text-muted-foreground/20 mb-3" />
              <p className="text-muted-foreground">Select a conversation</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ConversationItem({ pubkey, isActive, onClick, unreadCount, latestTimestamp }: {
  pubkey: string; isActive: boolean; onClick: () => void; unreadCount: number; latestTimestamp: number;
}) {
  const { profile } = useNostrProfile(pubkey);
  const name = useDisplayName(pubkey, profile, pubkey.slice(0, 12));
  const hasUnread = unreadCount > 0;
  
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center gap-3 px-4 py-3 hover:bg-muted/50 transition-colors text-left ${
        isActive ? 'bg-primary/5 border-r-2 border-primary' : ''
      } ${hasUnread && !isActive ? 'bg-primary/[0.03]' : ''}`}
    >
      {/* Avatar with unread dot */}
      <div className="relative shrink-0">
        {profile?.picture ? (
          <img src={profile.picture} alt="" className="w-10 h-10 rounded-full object-cover" />
        ) : (
          <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
            <User className="w-5 h-5 text-primary/60" />
          </div>
        )}
        {hasUnread && (
          <div className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-primary border-2 border-background flex items-center justify-center">
            <span className="text-[8px] font-bold text-primary-foreground">{unreadCount > 9 ? '9+' : unreadCount}</span>
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 min-w-0">
            <p className={`text-sm truncate ${hasUnread ? 'font-bold text-foreground' : 'font-medium'}`}>
              {name}
            </p>
            <VerifiedBadge nip05={profile?.nip05} pubkey={pubkey} size="xs" />
          </div>
          {latestTimestamp > 0 && (
            <span className={`text-[10px] shrink-0 ${hasUnread ? 'text-primary font-semibold' : 'text-muted-foreground'}`}>
              {timeAgo(latestTimestamp)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <p className={`text-xs truncate ${hasUnread ? 'text-foreground/70 font-medium' : 'text-muted-foreground'}`}>
            {hasUnread ? `${unreadCount} new message${unreadCount !== 1 ? 's' : ''}` : 'Encrypted conversation'}
          </p>
          {hasUnread && (
            <div className="w-2 h-2 rounded-full bg-primary shrink-0" />
          )}
        </div>
      </div>
    </button>
  );
}

function RequestItem({ pubkey, isActive, onAccept, onDecline, onClick }: {
  pubkey: string; isActive: boolean; onAccept: () => void; onDecline: () => void; onClick: () => void;
}) {
  const { profile } = useNostrProfile(pubkey);
  const name = useDisplayName(pubkey, profile, pubkey.slice(0, 12));

  return (
    <div className={`flex items-center gap-3 px-4 py-3 border-b border-border transition-colors ${
      isActive ? 'bg-primary/5 border-r-2 border-r-primary' : 'hover:bg-muted/30'
    }`}>
      <button onClick={onClick} className="flex items-center gap-3 flex-1 min-w-0 text-left">
        {profile?.picture ? (
          <img src={profile.picture} alt="" className="w-10 h-10 rounded-full object-cover opacity-70" />
        ) : (
          <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
            <User className="w-5 h-5 text-muted-foreground/40" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 min-w-0">
            <p className="font-medium text-sm truncate">{name}</p>
            <VerifiedBadge nip05={profile?.nip05} pubkey={pubkey} size="xs" />
          </div>
          <p className="text-[10px] text-muted-foreground flex items-center gap-1">
            <Lock className="w-2.5 h-2.5" /> Message hidden — tap to review
          </p>
        </div>
      </button>
      <div className="flex items-center gap-1 shrink-0">
        <button
          onClick={onAccept}
          className="p-1.5 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
          title="Accept"
        >
          <Check className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={onDecline}
          className="p-1.5 rounded-lg bg-red-500/10 text-red-500 hover:bg-red-500/20 transition-colors"
          title="Decline"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

function PendingRequestView({ peerPubkey, onBack, onAccept, onDecline }: {
  peerPubkey: string; onBack: () => void; onAccept: () => void; onDecline: () => void;
}) {
  const { profile } = useNostrProfile(peerPubkey);
  const name = useDisplayName(peerPubkey, profile, peerPubkey.slice(0, 12));

  return (
    <>
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
        <button onClick={onBack} className="md:hidden p-1 rounded-lg hover:bg-muted">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <Link to={`/profile/${peerPubkey}`} className="flex items-center gap-2">
          {profile?.picture ? (
            <img src={profile.picture} alt="" className="w-8 h-8 rounded-full object-cover opacity-70" />
          ) : (
            <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center">
              <User className="w-4 h-4 text-muted-foreground/40" />
            </div>
          )}
          <div>
            <div className="flex items-center gap-1">
              <p className="font-semibold text-sm">{name}</p>
              <VerifiedBadge nip05={profile?.nip05} pubkey={peerPubkey} size="xs" />
            </div>
            <p className="text-[10px] text-amber-500 flex items-center gap-1 font-medium">
              <Shield className="w-2.5 h-2.5" /> Message request
            </p>
          </div>
        </Link>
      </div>

      {/* Gated content */}
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="text-center max-w-xs space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-amber-500/10 flex items-center justify-center mx-auto">
            <Shield className="w-8 h-8 text-amber-500" />
          </div>
          <div>
            <h3 className="text-sm font-bold mb-1">Message Request</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              <strong>{name}</strong> wants to message you. You don't follow this person.
              Accept to see their messages, or decline to hide this request.
            </p>
          </div>

          {/* Blurred preview placeholder */}
          <div className="rounded-xl bg-muted/50 border border-border p-4 relative overflow-hidden">
            <div className="space-y-2 blur-md select-none pointer-events-none" aria-hidden="true">
              <div className="h-3 w-3/4 bg-muted-foreground/20 rounded" />
              <div className="h-3 w-1/2 bg-muted-foreground/20 rounded" />
              <div className="h-3 w-2/3 bg-muted-foreground/20 rounded" />
            </div>
            <div className="absolute inset-0 flex items-center justify-center">
              <Lock className="w-5 h-5 text-muted-foreground/30" />
            </div>
          </div>

          <div className="flex gap-2 justify-center pt-2">
            <button
              onClick={onDecline}
              className="px-5 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-muted transition-colors"
            >
              Decline
            </button>
            <button
              onClick={onAccept}
              className="px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" /> Accept
            </button>
          </div>

          <p className="text-[10px] text-muted-foreground">
            Accepting lets you read and reply to their messages.
          </p>
        </div>
      </div>
    </>
  );
}

// ── Helpers: detect media URLs and inline NIP-17 file data in message content ──
const IMAGE_URL_RE = /https?:\/\/\S+\.(?:jpg|jpeg|png|gif|webp|svg|bmp|avif)(?:\?\S*)?/gi;
const VIDEO_URL_RE = /https?:\/\/\S+\.(?:mp4|webm|mov|mkv|avi)(?:\?\S*)?/gi;
const INLINE_IMAGE_RE = /data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+/gi;
const INLINE_VIDEO_RE = /data:video\/(?:mp4|webm|quicktime);base64,[A-Za-z0-9+/=]+/gi;

/** Extract media URLs/data and remaining text from a message */
function parseMessageMedia(content: string): { text: string; images: string[]; videos: string[] } {
  const images = [...(content.match(IMAGE_URL_RE) || []), ...(content.match(INLINE_IMAGE_RE) || [])];
  const videos = [...(content.match(VIDEO_URL_RE) || []), ...(content.match(INLINE_VIDEO_RE) || [])];
  // Remove media entries from text display
  let text = content;
  for (const url of [...images, ...videos]) {
    text = text.replace(url, '').trim();
  }
  // Other inline kind 15 file data is shown as an attachment label, not raw base64.
  if (text.startsWith('data:') && images.length === 0 && videos.length === 0) {
    text = '[File attachment]';
  }
  return { text, images, videos };
}

interface PendingDmMedia {
  file: File;
  previewUrl: string;
  type: 'image' | 'video' | 'audio' | 'file';
  name: string;
}

const QUICK_REACTIONS = ['👍', '❤️', '😂'];

function DmFileContent({ info, onOpenImage }: {
  info: Nip17FileInfo;
  onOpenImage: (url: string) => void;
}) {
  const [fetchedUrl, setFetchedUrl] = useState<string | null>(null);
  const [loadingState, setLoadingState] = useState(false);
  const [errorState, setErrorState] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (info.type === 'inline') return;
    let cancelled = false;
    let created: string | null = null;
    const load = async () => {
      setLoadingState(true);
      setErrorState(null);
      setFetchedUrl(null);
      try {
        const bytes = await decryptKind15File(info);
        if (cancelled) return;
        const blob = new Blob([bytes as unknown as BlobPart], { type: info.mimeType || 'application/octet-stream' });
        created = URL.createObjectURL(blob);
        setFetchedUrl(created);
      } catch (e) {
        if (!cancelled) setErrorState(e instanceof Error ? e.message : 'Failed to decrypt file');
      } finally {
        if (!cancelled) setLoadingState(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [info, attempt]);

  const url = info.type === 'inline' ? (info.dataUrl || null) : fetchedUrl;
  const loading = info.type === 'inline' ? false : loadingState;
  const error = info.type === 'inline' ? null : errorState;

  const ext = (info.mimeType.split('/')[1] || 'bin').replace(/[^a-z0-9.+-]/gi, '');
  const fileName = info.fileName || (info.hash ? `file_${info.hash.slice(0, 8)}.${ext}` : `file.${ext}`);
  const mime = info.mimeType || '';

  if (loading) {
    return (
      <div data-dm-file="loading" className="px-3 py-3 text-xs flex items-center gap-1.5 opacity-80">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Decrypting file...
      </div>
    );
  }
  if (error) {
    return (
      <div data-dm-file="error" className="px-3 py-2 text-xs flex items-center gap-2">
        <span className="text-red-500">{error}</span>
        <button
          type="button"
          title="Retry file"
          onClick={() => setAttempt((n) => n + 1)}
          className="inline-flex items-center gap-1 rounded border border-current px-1.5 py-0.5 text-[10px]"
        >
          <RefreshCw className="w-3 h-3" /> Retry
        </button>
      </div>
    );
  }
  if (!url) {
    return <div data-dm-file="empty" className="px-3 py-2 text-xs opacity-70">File unavailable</div>;
  }
  if (mime.startsWith('image/')) {
    return (
      <button type="button" onClick={() => onOpenImage(url)} className="block w-full focus:outline-none">
        <img
          data-dm-file="image"
          src={url}
          alt={fileName}
          className="w-full max-h-72 object-contain"
          loading="lazy"
        />
      </button>
    );
  }
  if (mime.startsWith('video/')) {
    return (
      <video
        data-dm-file="video"
        src={url}
        controls
        preload="metadata"
        className="w-full max-h-72"
      />
    );
  }
  if (mime.startsWith('audio/')) {
    return (
      <audio data-dm-file="audio" src={url} controls className="w-full px-2 py-2" />
    );
  }
  return (
    <a
      data-dm-file="download"
      href={url}
      download={fileName}
      className="flex items-center gap-2 px-3 py-2.5 text-xs underline break-all"
    >
      <Download className="w-4 h-4 shrink-0" />
      <span>{fileName}</span>
    </a>
  );
}

function ChatArea({ peerPubkey, myPubkey, onBack, messages, reactions, readReceipts, decrypting, decryptError, onRetry, onMessageSent, onMessageEdited, onReactionSent, onReactionRemoved }: {
  peerPubkey: string; myPubkey: string; onBack: () => void;
  messages: DmMessage[]; reactions: DmReaction[]; readReceipts: DmReadReceipt[];
  decrypting: boolean; decryptError: string | null;
  onRetry: () => void;
  onMessageSent: (rumor: Rumor, file?: Nip17FileInfo | null) => void;
  onMessageEdited: (targetId: string, content: string) => void;
  onReactionSent: (reaction: DmReaction) => void;
  onReactionRemoved: (reaction: { targetId: string; from: string; emoji: string }) => void;
}) {
  const { profile } = useNostrProfile(peerPubkey);
  const peerName = useDisplayName(peerPubkey, profile, peerPubkey.slice(0, 12));
  const { publish } = useNostrPublish();
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => getDeletedDMs());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [replyingTo, setReplyingTo] = useState<DmMessage | null>(null);
  const [editingMessage, setEditingMessage] = useState<DmMessage | null>(null);
  const sentReceiptsRef = useRef<Set<string>>(new Set(getSentReadReceiptIds()));
  const receiptInFlightRef = useRef(false);

  const conversationMessages = useMemo(
    () => messages
      .filter(m => m.peer === peerPubkey && !deletedIds.has(m.id))
      .sort((a, b) => a.created_at - b.created_at),
    [messages, peerPubkey, deletedIds],
  );

  let latestSubject = '';
  for (let i = conversationMessages.length - 1; i >= 0; i -= 1) {
    const subject = conversationMessages[i].subject;
    if (subject && subject.trim()) {
      latestSubject = subject.trim();
      break;
    }
  }

  // Mark incoming messages seen on the peer's side with wrapped kind-7 👀 receipts.
  useEffect(() => {
    if (decrypting) return;
    const pending = conversationMessages
      .filter(m => (
        m.from === peerPubkey
        && !m.legacy
        && m.decrypted
        && (m.kind === 14 || m.kind === 15)
        && !sentReceiptsRef.current.has(m.id)
      ))
      .map(m => m.id);
    if (pending.length === 0 || receiptInFlightRef.current) return;
    const signer = getActiveNip44Signer();
    if (!signer) return;
    receiptInFlightRef.current = true;
    void (async () => {
      try {
        for (let i = 0; i < pending.length; i += 20) {
          const chunk = pending.slice(i, i + 20);
          await sendNip17ReadReceipts(signer, peerPubkey, chunk);
          chunk.forEach(id => sentReceiptsRef.current.add(id));
          persistSentReadReceiptIds(sentReceiptsRef.current);
        }
      } catch (e) {
        console.warn('Read receipt send failed:', e instanceof Error ? e.message : e);
      } finally {
        receiptInFlightRef.current = false;
      }
    })();
  }, [conversationMessages, decrypting, peerPubkey]);

  // ── Delete a DM ────────────────────────────────────────────────
  const handleDelete = useCallback(async (eventId: string) => {
    setDeleting(true);
    const target = conversationMessages.find(m => m.id === eventId);
    try {
      if (target?.legacy) {
        // Old kind 4 keeps the public NIP-09 deletion path.
        await publish({
          kind: 5,
          content: 'Deleted',
          tags: [['e', eventId]],
          created_at: Math.floor(Date.now() / 1000),
        });
      } else {
        // NIP-17 messages delete via a gift-wrapped kind 5.
        const signer = getActiveNip44Signer();
        if (!signer) throw new Error('NIP-44 signer unavailable');
        await sendNip17Deletion(signer, peerPubkey, eventId);
      }
    } catch (e) {
      console.warn('Failed to publish deletion event:', e instanceof Error ? e.message : 'unknown error');
      // Still hide locally even if relay publish fails
    }
    markDMDeleted(eventId);
    setDeletedIds(prev => {
      const next = new Set(prev);
      next.add(eventId);
      return next;
    });
    setConfirmDeleteId(null);
    setDeleting(false);
  }, [publish, conversationMessages, peerPubkey]);

  const handleReact = useCallback(async (msg: DmMessage, emoji: string) => {
    setSendError(null);
    const signer = getActiveNip44Signer();
    if (!signer) {
      setSendError('NIP-44 encryption is required for reactions.');
      return;
    }
    const mine = reactions.some(r => r.targetId === msg.id && r.from === myPubkey && r.emoji === emoji);
    try {
      const { rumor } = await sendNip17Reaction(
        signer,
        peerPubkey,
        { id: msg.id, from: msg.from },
        emoji,
        mine,
      );
      if (mine) {
        onReactionRemoved({ targetId: msg.id, from: myPubkey, emoji });
      } else {
        onReactionSent({
          id: rumor.id,
          eventId: rumor.id,
          from: myPubkey,
          peer: peerPubkey,
          targetId: msg.id,
          emoji,
          created_at: rumor.created_at,
        });
      }
    } catch (e) {
      setSendError(e instanceof Error ? e.message : 'Failed to send reaction');
    }
  }, [reactions, myPubkey, peerPubkey, onReactionSent, onReactionRemoved]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversationMessages.length]);

  // ── Media selection (encrypted kind 15 on send) ──────────────────
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [pendingMedia, setPendingMedia] = useState<PendingDmMedia[]>([]);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const handleFileUpload = useCallback((file: File) => {
    setSendError(null);
    if (file.size > 25 * 1024 * 1024) {
      setSendError('File is too large (max 25 MB).');
      return;
    }
    const type: PendingDmMedia['type'] = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('video/')
        ? 'video'
        : file.type.startsWith('audio/')
          ? 'audio'
          : 'file';
    const previewUrl = URL.createObjectURL(file);
    setPendingMedia(prev => [...prev, { file, previewUrl, type, name: file.name }]);
  }, []);

  // ── Clipboard paste for images ──────────────────────────────────
  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageItem = Array.from(items).find(
      item => item.kind === 'file' && (item.type.startsWith('image/') || item.type.startsWith('video/'))
    );
    if (!imageItem) return;
    e.preventDefault();
    const file = imageItem.getAsFile();
    if (file) handleFileUpload(file);
  }, [handleFileUpload]);

  const removePendingMedia = (index: number) => {
    setPendingMedia(prev => {
      const target = prev[index];
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  };

  const handleSend = async () => {
    const hasText = message.trim().length > 0;
    const hasMedia = pendingMedia.length > 0;
    if (!hasText && !hasMedia) return;

    const textToSend = message.trim();
    const mediaToSend = [...pendingMedia];
    const replyTarget = replyingTo;
    const editTarget = editingMessage;
    setSendError(null);
    setSending(true);
    let textSent = false;
    try {
      if (editTarget && !textToSend) {
        throw new Error('Message text is required for an edit.');
      }
      // New messages go out only as NIP-17 wraps. A signer without NIP-44
      // fails here; there is no silent fallback to legacy kind 4.
      const signer = getActiveNip44Signer();
      if (!signer) {
        throw new Error('NIP-44 encryption is required for private messages. The message was not sent.');
      }
      if (textToSend) {
        if (editTarget) {
          await sendNip17DirectMessage(signer, peerPubkey, textToSend, { editOf: editTarget.id });
          onMessageEdited(editTarget.id, textToSend);
          setEditingMessage(null);
        } else {
          const { rumor } = await sendNip17DirectMessage(
            signer,
            peerPubkey,
            textToSend,
            replyTarget ? { replyTo: replyTarget.id } : {},
          );
          onMessageSent(rumor);
        }
        textSent = true;
        // Clear only the text that was sent; keep a draft typed while sending.
        setMessage(current => (current.trim() === textToSend ? '' : current));
      }
      for (const media of mediaToSend) {
        const bytes = new Uint8Array(await media.file.arrayBuffer());
        const { rumor, file } = await sendNip17FileMessage(signer, peerPubkey, bytes, {
          mimeType: media.file.type || 'application/octet-stream',
          fileName: media.name,
          ...(replyTarget && !textToSend ? { replyTo: replyTarget.id } : {}),
        });
        onMessageSent(rumor, file);
        URL.revokeObjectURL(media.previewUrl);
        setPendingMedia(prev => prev.filter(p => p.previewUrl !== media.previewUrl));
      }
      if (textSent || mediaToSend.length > 0) {
        // Keep a new reply target chosen while the send was in flight.
        setReplyingTo(current => (current && current.id === replyTarget?.id ? null : current));
      }
    } catch (e) {
      console.error('Failed to send DM:', e instanceof Error ? e.message : 'unknown error');
      setSendError(e instanceof Error ? e.message : 'The message was not sent.');
      if (!textSent) setMessage(textToSend);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {/* Chat Header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
        <button onClick={onBack} className="md:hidden p-1 rounded-lg hover:bg-muted">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <Link to={`/profile/${peerPubkey}`} className="flex items-center gap-2 min-w-0">
          {profile?.picture ? (
            <img src={profile.picture} alt="" className="w-8 h-8 rounded-full object-cover" />
          ) : (
            <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center">
              <User className="w-4 h-4 text-primary/60" />
            </div>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <p className="font-semibold text-sm truncate">{peerName}</p>
              <VerifiedBadge nip05={profile?.nip05} pubkey={peerPubkey} size="xs" />
            </div>
            <p className="text-[10px] text-muted-foreground flex items-center gap-1 min-w-0">
              <Lock className="w-2.5 h-2.5 shrink-0" /> <span>NIP-17 encrypted</span>
              {latestSubject && <span className="truncate">· Subject: {latestSubject}</span>}
            </p>
          </div>
        </Link>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {decryptError && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
            <p className="text-[11px] text-amber-700 dark:text-amber-400">{decryptError}</p>
            <button
              onClick={onRetry}
              className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted"
            >
              <RefreshCw className="w-3 h-3" /> Retry
            </button>
          </div>
        )}
        {decrypting && conversationMessages.length === 0 ? (
          <div className="text-center py-8">
            <div className="w-6 h-6 border-2 border-primary/20 border-t-primary rounded-full animate-spin mx-auto mb-2" />
            <p className="text-sm text-muted-foreground">Decrypting messages...</p>
          </div>
        ) : conversationMessages.length === 0 ? (
          <div className="text-center py-8">
            <Lock className="w-8 h-8 mx-auto text-muted-foreground/30 mb-2" />
            <p className="text-sm text-muted-foreground">Messages are encrypted end-to-end.</p>
            <p className="text-xs text-muted-foreground mt-1">Send a message to start the conversation.</p>
          </div>
        ) : (
          conversationMessages.map((msg, i) => {
            const isLegacyMedia = msg.kind !== 15 || !msg.file;
            const { text, images, videos } = isLegacyMedia
              ? parseMessageMedia(msg.content)
              : { text: '', images: [], videos: [] };
            const isMine = msg.from === myPubkey;
            const isConfirming = confirmDeleteId === msg.id;
            const messageReactions = reactions.filter(r => r.targetId === msg.id);
            const groupedReactions = new Map<string, { count: number; mine: boolean }>();
            for (const reaction of messageReactions) {
              const entry = groupedReactions.get(reaction.emoji) || { count: 0, mine: false };
              entry.count += 1;
              if (reaction.from === myPubkey) entry.mine = true;
              groupedReactions.set(reaction.emoji, entry);
            }
            const replyTarget = msg.replyTo
              ? conversationMessages.find(m => m.id === msg.replyTo)
              : undefined;
            const seenByPeer = isMine
              && !msg.legacy
              && readReceipts.some(r => r.from === peerPubkey && r.messageIds.includes(msg.id));

            return (
              <div
                key={msg.id || i}
                data-message-id={msg.id}
                className={`flex ${isMine ? 'justify-end' : 'justify-start'} group`}
              >
                {!isConfirming && (
                  <div className="self-center flex items-center gap-0.5 mr-1.5 shrink-0 opacity-70 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                    <button
                      type="button"
                      title="Reply to message"
                      onClick={(e) => {
                        e.stopPropagation();
                        setReplyingTo(msg);
                        setEditingMessage(null);
                      }}
                      className="p-1 rounded-full hover:bg-muted text-muted-foreground"
                    >
                      <Reply className="w-3 h-3" />
                    </button>
                    {isMine && !msg.legacy && (
                      <button
                        type="button"
                        title="Edit message"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingMessage(msg);
                          setReplyingTo(null);
                          setMessage(msg.content);
                        }}
                        className="p-1 rounded-full hover:bg-muted text-muted-foreground"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                    {QUICK_REACTIONS.map((emoji) => {
                      const mine = messageReactions.some(r => r.from === myPubkey && r.emoji === emoji);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          data-quick-reaction={emoji}
                          title={mine ? `Remove reaction ${emoji}` : `React with ${emoji}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleReact(msg, emoji);
                          }}
                          className="p-1 rounded-full hover:bg-muted text-xs leading-none"
                        >
                          {emoji}
                        </button>
                      );
                    })}
                    {isMine && (
                      <button
                        type="button"
                        title="Delete message"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(msg.id);
                        }}
                        className="p-1 rounded-full hover:bg-red-500/10 text-muted-foreground/60 hover:text-red-500"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                )}

                <div className={`flex flex-col ${isMine ? 'items-end' : 'items-start'} max-w-[80%] min-w-0`}>
                  {/* Delete confirmation */}
                  {isConfirming && (
                    <div className="flex items-center gap-1.5 mb-1.5 px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/20 animate-in fade-in">
                      <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      <span className="text-[11px] text-red-600 dark:text-red-400 font-medium">Delete this message?</span>
                      <button
                        onClick={() => handleDelete(msg.id)}
                        disabled={deleting}
                        className="px-2 py-0.5 rounded-md bg-red-500 text-white text-[11px] font-medium hover:bg-red-600 disabled:opacity-50 shrink-0"
                      >
                        {deleting ? '...' : 'Delete'}
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-0.5 rounded-md border border-border text-[11px] text-muted-foreground hover:text-foreground shrink-0"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  <div
                    className={`rounded-2xl text-sm overflow-hidden ${
                      isMine
                        ? 'bg-primary text-primary-foreground rounded-br-md'
                        : 'bg-muted rounded-bl-md'
                    }`}
                  >
                    {msg.replyTo && (
                      <div className={`mx-2 mt-2 rounded-lg border-l-2 px-2 py-1 text-[11px] ${
                        isMine
                          ? 'border-primary-foreground/50 bg-primary-foreground/10 text-primary-foreground/85'
                          : 'border-primary/50 bg-background/60 text-muted-foreground'
                      }`}>
                        <p className="font-medium truncate">
                          {replyTarget ? (replyTarget.from === myPubkey ? 'You' : peerName) : 'Earlier message'}
                        </p>
                        <p className="truncate">
                          {replyTarget
                            ? (replyTarget.file ? '[File]' : replyTarget.content)
                            : 'Original message unavailable'}
                        </p>
                      </div>
                    )}
                    {msg.subject !== undefined && msg.subject !== '' && (
                      <p className={`px-3 pt-2 text-[10px] font-semibold uppercase tracking-wide ${
                        isMine ? 'text-primary-foreground/75' : 'text-muted-foreground'
                      }`}>
                        Subject: {msg.subject}
                      </p>
                    )}

                    {/* Kind 15 file messages (inline data or encrypted Blossom) */}
                    {msg.file && (
                      <DmFileContent info={msg.file} onOpenImage={setLightboxUrl} />
                    )}

                    {/* Inline images from plain text messages */}
                    {isLegacyMedia && images.length > 0 && (
                      <div className={`overflow-hidden ${text ? 'rounded-t-2xl' : isMine ? 'rounded-2xl rounded-br-md' : 'rounded-2xl rounded-bl-md'} ${images.length > 1 ? 'grid grid-cols-2 gap-0.5' : ''}`}>
                        {images.map((url, j) => (
                          <button
                            key={j}
                            onClick={() => setLightboxUrl(url)}
                            className="block w-full focus:outline-none"
                          >
                            <img
                              src={url}
                              alt=""
                              className={`w-full object-cover ${images.length > 1 ? 'max-h-40' : 'max-h-72'}`}
                              loading="lazy"
                            />
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Inline videos from plain text messages */}
                    {isLegacyMedia && videos.length > 0 && (
                      <div className={`overflow-hidden ${text ? 'rounded-t-2xl' : isMine ? 'rounded-2xl rounded-br-md' : 'rounded-2xl rounded-bl-md'}`}>
                        {videos.map((url, j) => (
                          <video
                            key={`v-${j}`}
                            src={url}
                            controls
                            preload="metadata"
                            className="w-full max-h-72"
                          />
                        ))}
                      </div>
                    )}

                    {/* Text content + timestamp */}
                    <div className="px-3 py-2">
                      {text && <p className="whitespace-pre-wrap break-words">{text}</p>}
                      <p className={`text-[10px] flex items-center gap-1.5 ${text ? 'mt-0.5' : ''} ${
                        isMine ? 'text-primary-foreground/60' : 'text-muted-foreground'
                      }`}>
                        <span>{timeAgo(msg.created_at)}</span>
                        {msg.edited && <span>edited</span>}
                        {seenByPeer && (
                          <span className="inline-flex items-center gap-0.5" title="Read by recipient">
                            <Eye className="w-3 h-3" /> Seen
                          </span>
                        )}
                        {msg.legacy && (
                          <span
                            className={`rounded px-1 py-px text-[9px] font-medium ${
                              isMine
                                ? 'bg-primary-foreground/15 text-primary-foreground/80'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                            }`}
                            title="Old NIP-04 kind 4 message"
                          >
                            Old kind 4 (NIP-04)
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Reaction chips */}
                  {groupedReactions.size > 0 && (
                    <div className={`flex flex-wrap gap-1 mt-1 ${isMine ? 'justify-end' : 'justify-start'}`}>
                      {[...groupedReactions.entries()].map(([emoji, group]) => (
                        <button
                          key={emoji}
                          type="button"
                          data-reaction-chip={emoji}
                          data-reaction-count={group.count}
                          data-reaction-mine={group.mine ? 'true' : 'false'}
                          title={group.mine ? `Remove reaction ${emoji}` : `React with ${emoji}`}
                          onClick={() => void handleReact(msg, emoji)}
                          className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] ${
                            group.mine
                              ? 'border-primary/40 bg-primary/10 text-foreground'
                              : 'border-border bg-muted/60 text-muted-foreground'
                          }`}
                        >
                          <span>{emoji}</span>
                          <span>{group.count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {sendError && (
        <div className="border-t border-border px-3 pt-2">
          <div className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-red-500/10 border border-red-500/20">
            <p className="text-xs text-red-500 flex-1">{sendError}</p>
            <button onClick={() => setSendError(null)} className="text-red-500 hover:text-red-400">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Reply / edit bar */}
      {(replyingTo || editingMessage) && (
        <div className="border-t border-border px-3 pt-2">
          <div className="flex items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5 text-xs">
            {editingMessage ? <Pencil className="w-3.5 h-3.5 shrink-0 text-primary" /> : <Reply className="w-3.5 h-3.5 shrink-0 text-primary" />}
            <div className="min-w-0 flex-1">
              <p className="font-medium text-[11px]">
                {editingMessage ? 'Editing message' : `Replying to ${replyingTo?.from === myPubkey ? 'yourself' : peerName}`}
              </p>
              <p className="truncate text-[11px] text-muted-foreground">
                {editingMessage ? editingMessage.content : (replyingTo?.file ? '[File]' : replyingTo?.content)}
              </p>
            </div>
            <button
              type="button"
              title="Cancel reply"
              onClick={() => {
                if (editingMessage) setMessage('');
                setEditingMessage(null);
                setReplyingTo(null);
              }}
              className="p-1 rounded-full hover:bg-background text-muted-foreground"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Media preview strip */}
      {pendingMedia.length > 0 && (
        <div className="border-t border-border px-3 pt-2 pb-1">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {pendingMedia.map((media, i) => (
              <div key={i} className="relative shrink-0 group">
                {media.type === 'image' ? (
                  <img src={media.previewUrl} alt={media.name} className="w-16 h-16 rounded-lg object-cover border border-border" />
                ) : media.type === 'video' ? (
                  <div className="w-16 h-16 rounded-lg border border-border bg-muted flex items-center justify-center">
                    <Play className="w-6 h-6 text-muted-foreground" />
                  </div>
                ) : media.type === 'audio' ? (
                  <div className="w-16 h-16 rounded-lg border border-border bg-muted flex items-center justify-center">
                    <Film className="w-6 h-6 text-muted-foreground" />
                  </div>
                ) : (
                  <div className="w-16 h-16 rounded-lg border border-border bg-muted flex items-center justify-center">
                    <FileText className="w-6 h-6 text-muted-foreground" />
                  </div>
                )}
                <button
                  onClick={() => removePendingMedia(i)}
                  title="Remove attachment"
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-500 text-white flex items-center justify-center opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity shadow"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Input */}
      <div className="border-t border-border p-3">
        <div className="flex items-end gap-2">
          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,image/heic,image/heif,video/mp4,video/webm,video/quicktime,video/*,audio/*,application/pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              e.target.value = '';
              handleFileUpload(file);
            }}
          />

          {/* Media upload button */}
          <button
            onClick={() => fileInputRef.current?.click()}
            className="p-2.5 rounded-full transition-colors shrink-0 mb-0.5 text-muted-foreground hover:text-primary hover:bg-primary/5"
            title="Send image or video"
          >
            <Camera className="w-5 h-5" />
          </button>

          <textarea
            ref={textareaRef}
            value={message}
            onChange={e => setMessage(e.target.value)}
            onPaste={handlePaste}
            placeholder="Type a message..."
            className="flex-1 bg-muted rounded-2xl px-4 py-2.5 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary resize-none min-h-[42px] max-h-[120px]"
            rows={1}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                handleSend();
              }
            }}
            onInput={e => {
              const target = e.target as HTMLTextAreaElement;
              target.style.height = 'auto';
              target.style.height = Math.min(target.scrollHeight, 120) + 'px';
            }}
          />
          <button
            onClick={handleSend}
            disabled={(!message.trim() && pendingMedia.length === 0) || sending}
            title={editingMessage ? 'Save edit' : 'Send message'}
            className="p-2.5 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors shrink-0 mb-0.5"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Image lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors"
          >
            <X className="w-6 h-6" />
          </button>
          <img
            src={lightboxUrl}
            alt=""
            className="max-w-full max-h-full object-contain rounded-lg"
            onClick={e => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
}
