import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft, Check, Copy, Loader2, Lock, MessageCircle, Plus, RefreshCw,
  Send, Shield, Trash2, UserPlus, Users,
} from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrProfile } from '../hooks/useNostrQuery';
import { useDisplayName } from '../hooks/useNip05Verified';
import { timeAgo } from '../lib/utils';
import {
  addMlsMembers,
  createMlsGroup,
  ensureMlsKeyPackagePublished,
  leaveMlsGroup,
  loadMlsGroups,
  PRIVATE_MLS_MAX_MEMBERS,
  refetchMlsInbox,
  removeMlsMember,
  sendMlsMessage,
  subscribeMls,
  type MlsChatMessage,
  type MlsGroupRecord,
} from '../lib/mls/engine';

function parsePubkey(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Enter a pubkey');
  let value = trimmed;
  if (trimmed.startsWith('npub1') || trimmed.startsWith('nprofile1')) {
    const decoded = nip19.decode(trimmed);
    if (decoded.type === 'npub') value = decoded.data;
    else if (decoded.type === 'nprofile') value = decoded.data.pubkey;
    else throw new Error('Expected an npub or nprofile');
  }
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error('Invalid pubkey');
  return value.toLowerCase();
}

function parsePubkeyList(input: string): string[] {
  return input
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parsePubkey);
}

function shortKey(pubkey: string): string {
  return pubkey.length > 16 ? `${pubkey.slice(0, 10)}...${pubkey.slice(-6)}` : pubkey;
}

function SenderName({ pubkey, mine }: { pubkey: string; mine: boolean }) {
  const { profile } = useNostrProfile(pubkey);
  const name = useDisplayName(pubkey, profile, shortKey(pubkey));
  return <>{mine ? 'You' : name}</>;
}

function MessageRow({ message, onCopy }: { message: MlsChatMessage; onCopy: (text: string) => void }) {
  return (
    <div className={`flex ${message.mine ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm ${
          message.mine
            ? 'bg-primary text-primary-foreground rounded-br-md'
            : 'bg-muted text-foreground rounded-bl-md'
        }`}
      >
        {!message.mine && (
          <p className="text-[10px] font-semibold opacity-70 mb-0.5">
            <SenderName pubkey={message.from} mine={false} />
          </p>
        )}
        <p className="whitespace-pre-wrap break-words">{message.text}</p>
        <div className={`flex items-center gap-2 mt-1 text-[10px] ${message.mine ? 'text-primary-foreground/70' : 'text-muted-foreground'}`}>
          <span>{timeAgo(message.at)}</span>
          <button onClick={() => onCopy(message.text)} className="hover:underline inline-flex items-center gap-0.5">
            <Copy className="w-2.5 h-2.5" /> Copy
          </button>
        </div>
      </div>
    </div>
  );
}

export default function GroupsPage() {
  const { user } = useAppContext();
  const [groups, setGroups] = useState<MlsGroupRecord[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [messages, setMessages] = useState<Record<string, MlsChatMessage[]>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupMembers, setNewGroupMembers] = useState('');
  const [newGroupVisibility, setNewGroupVisibility] = useState<'private' | 'open'>('private');
  const [newGroupLegacyCompatible, setNewGroupLegacyCompatible] = useState(false);
  const [inviteInput, setInviteInput] = useState('');
  const [messageText, setMessageText] = useState('');
  const [membersOpen, setMembersOpen] = useState(false);
  const [copied, setCopied] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const seenMessageIds = useRef(new Set<string>());

  const selected = useMemo(
    () => groups.find((g) => g.nostrGroupIdHex === selectedId) ?? null,
    [groups, selectedId],
  );
  const selectedMessages = useMemo(
    () => (selectedId ? (messages[selectedId] ?? []) : []),
    [messages, selectedId],
  );

  const addMessage = useCallback((message: MlsChatMessage) => {
    if (seenMessageIds.current.has(message.id)) return;
    seenMessageIds.current.add(message.id);
    setMessages((prev) => ({
      ...prev,
      [message.nostrGroupIdHex]: [...(prev[message.nostrGroupIdHex] ?? []), message]
        .sort((a, b) => a.at - b.at),
    }));
  }, []);

  const mergeMessages = useCallback((list: MlsChatMessage[]) => {
    for (const message of list) addMessage(message);
  }, [addMessage]);

  const reload = useCallback(async (pubkey: string, showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const inbox = await refetchMlsInbox(pubkey);
      const all = await loadMlsGroups(pubkey);
      setGroups(all);
      mergeMessages(inbox.messages);
      setSelectedId((current) => current || all[0]?.nostrGroupIdHex || '');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not refresh MLS groups');
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, [mergeMessages]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    void (async () => {
      try {
        await ensureMlsKeyPackagePublished(user.pubkey);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not publish MLS key package');
      }
      if (cancelled) return;
      seenMessageIds.current = new Set();
      setMessages({});
      setSelectedId('');
      setGroups([]);
      await reload(user.pubkey, false);
      if (cancelled) return;
      setLoading(false);
      unsubscribe = subscribeMls(user.pubkey, {
        onMessage: (message) => addMessage(message),
        onGroupsChanged: (next) => {
          setGroups(next);
          setSelectedId((current) => current || next[0]?.nostrGroupIdHex || '');
        },
        onError: (err) => setError(err.message),
      });
      if (cancelled) unsubscribe();
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [user, addMessage, reload]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [selectedMessages.length, selectedId]);

  const handleCopy = async (text: string, label = 'Copied') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      /* ignore */
    }
  };

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 p-4">
        <Lock className="w-16 h-16 text-muted-foreground/30" />
        <h2 className="text-lg font-semibold">Log in to access MLS groups</h2>
        <p className="text-sm text-muted-foreground text-center">
          Group messages use end-to-end MLS encryption.
        </p>
      </div>
    );
  }

  const handleCreateGroup = async () => {
    const name = newGroupName.trim() || 'MLS Group';
    let invitees: string[];
    try {
      invitees = parsePubkeyList(newGroupMembers);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid member list');
      return;
    }
    const others = [...new Set(invitees.filter((pk) => pk !== user.pubkey.toLowerCase()))];
    if (
      newGroupVisibility === 'private'
      && others.length > PRIVATE_MLS_MAX_MEMBERS - 1
    ) {
      setError(`Private groups can have at most ${PRIVATE_MLS_MAX_MEMBERS} members including you.`);
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const record = await createMlsGroup(user.pubkey, name, '', [], {
        visibility: newGroupVisibility,
        marmotV2: !newGroupLegacyCompatible,
      });
      setGroups(await loadMlsGroups(user.pubkey));
      setSelectedId(record.nostrGroupIdHex);
      setNewGroupName('');
      setNewGroupMembers('');
      setNewGroupOpen(false);
      if (invitees.length > 0) {
        await addMlsMembers(user.pubkey, record.nostrGroupIdHex, invitees);
        setGroups(await loadMlsGroups(user.pubkey));
        setNotice(`Invited ${invitees.length} member${invitees.length === 1 ? '' : 's'}`);
      } else {
        setNotice('Group created');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create group');
    } finally {
      setBusy(false);
    }
  };

  const handleSend = async () => {
    if (!selected || !messageText.trim()) return;
    setBusy(true);
    setError('');
    try {
      const sent = await sendMlsMessage(user.pubkey, selected.nostrGroupIdHex, messageText.trim());
      addMessage(sent);
      setMessageText('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send message');
    } finally {
      setBusy(false);
    }
  };

  const handleAddMember = async () => {
    if (!selected) return;
    let pubkey: string;
    try {
      pubkey = parsePubkey(inviteInput);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid pubkey');
      return;
    }
    if (
      selected.visibility === 'private'
      && new Set([
        ...selected.memberPubKeys.map((member) => member.toLowerCase()),
        pubkey,
      ]).size > PRIVATE_MLS_MAX_MEMBERS
    ) {
      setError(`Private groups can have at most ${PRIVATE_MLS_MAX_MEMBERS} members including you.`);
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await addMlsMembers(user.pubkey, selected.nostrGroupIdHex, [pubkey]);
      setGroups((prev) => prev.map((g) => (g.nostrGroupIdHex === updated.nostrGroupIdHex ? updated : g)));
      setInviteInput('');
      setNotice('Member invited');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not invite member');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveMember = async (pubkey: string) => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const updated = await removeMlsMember(user.pubkey, selected.nostrGroupIdHex, pubkey);
      setGroups((prev) => prev.map((g) => (g.nostrGroupIdHex === updated.nostrGroupIdHex ? updated : g)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove member');
    } finally {
      setBusy(false);
    }
  };

  const handleLeave = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      await leaveMlsGroup(user.pubkey, selected.nostrGroupIdHex);
      const remaining = await loadMlsGroups(user.pubkey);
      setGroups(remaining);
      setSelectedId(remaining[0]?.nostrGroupIdHex || '');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not leave group');
    } finally {
      setBusy(false);
    }
  };

  const isAdmin = selected ? selected.adminPubKeys.includes(user.pubkey.toLowerCase()) : false;

  return (
    <div className="flex h-[calc(100vh-64px)] lg:h-screen">
      <div className={`w-full md:w-80 border-r border-border flex flex-col ${selected ? 'hidden md:flex' : 'flex'}`}>
        <div className="p-4 border-b border-border">
          <div className="flex items-center justify-between mb-1">
            <h1 className="text-lg font-bold flex items-center gap-2">
              <Shield className="w-5 h-5 text-primary" /> MLS Groups
            </h1>
            <div className="flex items-center gap-1">
              <button
                onClick={() => void reload(user.pubkey, true)}
                className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                title="Refresh groups"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              <button
                onClick={() => setNewGroupOpen((v) => !v)}
                className={`p-1.5 rounded-lg transition-colors ${newGroupOpen ? 'bg-primary/10 text-primary' : 'hover:bg-muted text-muted-foreground hover:text-foreground'}`}
                title="New MLS group"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <Lock className="w-3 h-3" /> End-to-end encrypted with MLS (Marmot)
          </p>
          <Link to="/messages" className="text-[11px] text-primary hover:underline mt-1 inline-block">
            Direct messages
          </Link>

          {newGroupOpen && (
            <div className="mt-3 space-y-2">
              <input
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="Group name"
                maxLength={80}
                className="w-full bg-muted rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <div className="flex gap-1 bg-muted/60 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => setNewGroupVisibility('private')}
                  className={`flex-1 py-1.5 rounded-md text-[11px] font-medium transition-colors ${
                    newGroupVisibility === 'private'
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Lock className="w-3 h-3 inline mr-1" /> Private (max {PRIVATE_MLS_MAX_MEMBERS})
                </button>
                <button
                  type="button"
                  onClick={() => setNewGroupVisibility('open')}
                  className={`flex-1 py-1.5 rounded-md text-[11px] font-medium transition-colors ${
                    newGroupVisibility === 'open'
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Open (kind 445)
                </button>
              </div>
              <p className="text-[10px] text-muted-foreground">
                {newGroupVisibility === 'private'
                  ? 'Gift-wrapped to each member; relays do not see a group id.'
                  : 'Group events are published on relays with an opaque h tag.'}
              </p>
              <label className="flex items-start gap-2 text-[10px] text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={newGroupLegacyCompatible}
                  onChange={(e) => setNewGroupLegacyCompatible(e.target.checked)}
                  className="rounded border-border mt-0.5"
                />
                <span>
                  Legacy-compatible group (for Paytaca/OPTN members; omits the Marmot v2 app-data extension)
                </span>
              </label>
              <textarea
                value={newGroupMembers}
                onChange={(e) => setNewGroupMembers(e.target.value)}
                placeholder="Invite npub keys (optional, comma separated)"
                rows={2}
                className="w-full bg-muted rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary resize-none font-mono"
              />
              <button
                onClick={() => void handleCreateGroup()}
                disabled={busy}
                className="w-full px-3 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50 hover:bg-primary/90"
              >
                {busy ? 'Creating...' : 'Create group'}
              </button>
            </div>
          )}

          {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
          {notice && <p className="text-xs text-emerald-500 mt-2">{notice}</p>}
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
          ) : groups.length === 0 ? (
            <div className="p-6 text-center space-y-2">
              <Users className="w-10 h-10 mx-auto text-muted-foreground/40" />
              <p className="text-sm font-medium">No MLS groups yet</p>
              <p className="text-xs text-muted-foreground">
                Create a group and invite npub keys. Group members must open this page once to publish a key package.
              </p>
            </div>
          ) : (
            groups.map((group) => (
              <button
                key={group.nostrGroupIdHex}
                onClick={() => {
                  setSelectedId(group.nostrGroupIdHex);
                  if (selectedId !== group.nostrGroupIdHex) {
                    setMembersOpen(false);
                    setInviteInput('');
                  }
                }}
                className={`w-full text-left px-4 py-3 border-b border-border transition-colors hover:bg-muted/50 ${
                  selectedId === group.nostrGroupIdHex ? 'bg-primary/10' : ''
                }`}
              >
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                    <Shield className="w-4 h-4 text-primary" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold truncate">{group.name}</p>
                    <p className="text-[10px] text-muted-foreground">
                      {group.visibility === 'private' ? 'Private' : 'Open'} · {group.memberPubKeys.length} member{group.memberPubKeys.length === 1 ? '' : 's'}
                    </p>
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      {selected ? (
        <div className="flex-1 flex flex-col min-w-0">
          <div className="p-4 border-b border-border flex items-center gap-3">
            <button
              onClick={() => setSelectedId('')}
              className="md:hidden p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5 text-primary" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold truncate">{selected.name}</p>
              <p className="text-[11px] text-muted-foreground truncate">
                {selected.visibility === 'private' ? 'Private' : 'Open'} · {selected.memberPubKeys.length} member{selected.memberPubKeys.length === 1 ? '' : 's'} · MLS group {shortKey(selected.nostrGroupIdHex)}
              </p>
            </div>
            <button
              onClick={() => setMembersOpen((v) => !v)}
              className="px-2.5 py-1.5 rounded-lg border border-border text-xs flex items-center gap-1 hover:bg-muted"
            >
              <Users className="w-3.5 h-3.5" /> Members
            </button>
          </div>

          {membersOpen && (
            <div className="p-3 border-b border-border bg-muted/20 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold">Members</p>
                <button
                  onClick={() => void handleLeave()}
                  disabled={busy}
                  className="text-[11px] text-red-500 hover:underline disabled:opacity-50"
                >
                  Leave group
                </button>
              </div>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {selected.memberPubKeys.map((pk) => (
                  <div key={pk} className="flex items-center justify-between gap-2 rounded-lg bg-background px-2.5 py-1.5">
                    <span className="text-[11px] font-mono truncate">{shortKey(pk)}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {selected.adminPubKeys.includes(pk.toLowerCase()) && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-primary/10 text-primary">admin</span>
                      )}
                      {pk.toLowerCase() === user.pubkey.toLowerCase() && (
                        <span className="text-[9px] text-muted-foreground">you</span>
                      )}
                      {isAdmin && pk.toLowerCase() !== user.pubkey.toLowerCase() && (
                        <button
                          onClick={() => void handleRemoveMember(pk)}
                          disabled={busy}
                          className="p-1 rounded hover:bg-red-500/10 text-muted-foreground hover:text-red-500"
                          title="Remove member"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {isAdmin && (
                <div className="flex gap-2">
                  <input
                    value={inviteInput}
                    onChange={(e) => setInviteInput(e.target.value)}
                    placeholder="Invite npub or hex pubkey"
                    className="flex-1 bg-muted rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary font-mono"
                  />
                  <button
                    onClick={() => void handleAddMember()}
                    disabled={busy || !inviteInput.trim()}
                    className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50 flex items-center gap-1"
                  >
                    <UserPlus className="w-3.5 h-3.5" /> Invite
                  </button>
                </div>
              )}
              <button
                onClick={() => void handleCopy(selected.nostrGroupIdHex, 'Group id copied')}
                className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
              >
                <Copy className="w-3 h-3" /> Copy group id
              </button>
              {copied && <span className="text-[10px] text-emerald-500 ml-2">{copied}</span>}
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {selectedMessages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center gap-2 text-muted-foreground">
                <MessageCircle className="w-10 h-10 opacity-30" />
                <p className="text-sm">No messages yet.</p>
                <p className="text-xs max-w-xs">
                  {selected.visibility === 'private'
                    ? 'Messages are gift-wrapped to each member; relays do not see the group id.'
                    : 'Messages are MLS application messages; relays see encrypted kind 445 events.'}
                </p>
              </div>
            ) : (
              selectedMessages.map((message) => (
                <MessageRow key={message.id} message={message} onCopy={(text) => void handleCopy(text)} />
              ))
            )}
            <div ref={bottomRef} />
          </div>

          <div className="p-3 border-t border-border flex items-end gap-2">
            <textarea
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              rows={1}
              placeholder={`Message ${selected.name}`}
              className="flex-1 bg-muted rounded-xl px-3.5 py-2.5 text-sm resize-none focus:outline-none focus:ring-1 focus:ring-primary max-h-32"
            />
            <button
              onClick={() => void handleSend()}
              disabled={busy || !messageText.trim()}
              className="p-2.5 rounded-xl bg-primary text-primary-foreground disabled:opacity-50 hover:bg-primary/90"
              title="Send MLS message"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </button>
          </div>
        </div>
      ) : (
        <div className="hidden md:flex flex-1 items-center justify-center text-muted-foreground">
          <div className="text-center space-y-2 max-w-sm">
            <Shield className="w-12 h-12 mx-auto opacity-30" />
            <p className="text-sm font-medium">Select or create an MLS group</p>
            <p className="text-xs">
              Messages use the Marmot protocol (MLS RFC 9420) over NIP-EE kind 443, 444 and 445 events.
            </p>
            {copied && <p className="text-xs text-emerald-500 inline-flex items-center gap-1"><Check className="w-3 h-3" /> {copied}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
