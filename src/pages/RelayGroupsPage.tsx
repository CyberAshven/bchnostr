import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Hash,
  Info,
  Link2,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  MessageCircle,
  Pin,
  Radio,
  RefreshCw,
  Send,
  Settings2,
  Shield,
  UserPlus,
  Users,
} from 'lucide-react';
import { useAppContext } from '../hooks/useAppContext';
import { useRelayGroups, type GroupPublishResult } from '../hooks/useRelayGroups';
import { normalizeWssRelayUrl } from '../lib/relayPolicy';
import { timeAgo } from '../lib/utils';
import {
  MAX_NIP29_MESSAGE_CONTENT,
  buildCreateGroupTemplate,
  buildCreateInviteTemplate,
  buildDeleteEventTemplate,
  buildDeleteGroupTemplate,
  buildEditMetadataTemplate,
  buildGroupReference,
  buildPutUserTemplate,
  mergeGroupListEntryForRelay,
  buildRemoveUserTemplate,
  buildUpdatePinListTemplate,
  parseGroupReference,
  relayOkErrorLabel,
  type GroupListEntry,
  type GroupMetadata,
  type GroupMigrationWarning,
  type Nip29Template,
  type SubgroupNode,
} from '../lib/nip29';

const RELAY_STORAGE_KEY = 'bchnostr:relay-groups-relay';

interface PendingMigration {
  warning: GroupMigrationWarning;
  entries: GroupListEntry[];
  relayUrl: string;
  token: number;
}

function loadConfiguredRelays(): string[] {
  try {
    const cfg = JSON.parse(localStorage.getItem('nostr:app-config') || '{}') as {
      relayMetadata?: { relays?: Array<{ url?: unknown }> };
    };
    const list = cfg?.relayMetadata?.relays;
    if (!Array.isArray(list)) return [];
    const result: string[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || typeof entry.url !== 'string') continue;
      const normalized = normalizeWssRelayUrl(entry.url);
      if (normalized && !result.includes(normalized)) result.push(normalized);
    }
    return result;
  } catch {
    return [];
  }
}

function loadInitialRelay(configured: string[]): string {
  try {
    const saved = localStorage.getItem(RELAY_STORAGE_KEY);
    if (saved) {
      const normalized = normalizeWssRelayUrl(saved);
      if (normalized) return normalized;
    }
  } catch {
    // fall back to configured relay
  }
  return configured[0] ?? 'wss://nos.lol/';
}

function shortKey(pubkey: string | null | undefined): string {
  if (!pubkey) return 'unknown';
  return pubkey.length > 16 ? `${pubkey.slice(0, 10)}...${pubkey.slice(-6)}` : pubkey;
}

function ResultNotice({ result }: { result: GroupPublishResult | null }) {
  if (!result) return null;
  const label = result.errorKind
    ? relayOkErrorLabel(result.errorKind === 'signer' || result.errorKind === 'offline' || result.errorKind === 'timeout'
      || result.errorKind === 'invalid' || result.errorKind === 'connection'
      ? 'other'
      : result.errorKind)
    : 'Accepted';
  return (
    <div className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
      result.accepted
        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
        : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
    }`}>
      {result.accepted
        ? <CheckCircle className="w-4 h-4 shrink-0 mt-0.5" />
        : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
      <div className="min-w-0">
        <p className="font-semibold">
          {result.accepted ? 'Relay accepted the event' : result.errorKind === 'signer' || result.errorKind === 'offline' || result.errorKind === 'timeout' || result.errorKind === 'invalid' || result.errorKind === 'connection'
            ? (result.errorKind === 'signer' ? 'Signer' : result.errorKind === 'offline' ? 'Offline' : result.errorKind === 'timeout' ? 'Timeout' : result.errorKind === 'invalid' ? 'Invalid' : 'Connection')
            : label}
        </p>
        <p className="break-words mt-0.5">{result.message}</p>
      </div>
    </div>
  );
}

function GroupTree({
  nodes,
  selectedId,
  onSelect,
  depth = 0,
}: {
  nodes: SubgroupNode[];
  selectedId: string | null;
  onSelect: (groupId: string) => void;
  depth?: number;
}) {
  return (
    <div className="space-y-1">
      {nodes.map((node) => {
        const active = selectedId === node.groupId;
        return (
          <div key={node.groupId}>
            <button
              type="button"
              onClick={() => onSelect(node.groupId)}
              style={{ paddingLeft: `${10 + depth * 14}px` }}
              className={`w-full flex items-center gap-2 pr-2 py-2 rounded-lg text-left text-xs transition-colors ${
                active ? 'bg-primary/15 text-primary font-semibold' : 'hover:bg-muted text-foreground'
              }`}
            >
              {node.children.length > 0
                ? <ChevronDown className="w-3 h-3 shrink-0 text-muted-foreground" />
                : <ChevronRight className="w-3 h-3 shrink-0 text-muted-foreground/40" />}
              <span className="truncate flex-1">{node.metadata.name}</span>
              {node.metadata.private && <Lock className="w-3 h-3 shrink-0 text-muted-foreground" />}
              {node.metadata.closed && (
                <span className="text-[9px] font-bold uppercase text-amber-600 dark:text-amber-400">closed</span>
              )}
            </button>
            {node.children.length > 0 && (
              <GroupTree nodes={node.children} selectedId={selectedId} onSelect={onSelect} depth={depth + 1} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function MetadataBadge({ children, tone = 'default' }: { children: React.ReactNode; tone?: 'default' | 'warn' | 'lock' }) {
  const cls = tone === 'warn'
    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25'
    : tone === 'lock'
      ? 'bg-primary/10 text-primary border-primary/20'
      : 'bg-muted text-muted-foreground border-border';
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold ${cls}`}>
      {children}
    </span>
  );
}

function AdminModerationPanel({
  groupId,
  metadata,
  publishTemplate,
}: {
  groupId: string;
  metadata?: GroupMetadata;
  publishTemplate: (template: Nip29Template) => Promise<GroupPublishResult>;
}) {
  const [action, setAction] = useState<'put-user' | 'remove-user' | 'edit-metadata' | 'delete-event' | 'create-group' | 'delete-group' | 'create-invite' | 'update-pin-list'>('put-user');
  const [pubkey, setPubkey] = useState('');
  const [roles, setRoles] = useState('');
  const [reason, setReason] = useState('');
  const [eventId, setEventId] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [newGroupId, setNewGroupId] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [editName, setEditName] = useState('');
  const [editAbout, setEditAbout] = useState('');
  const [editPicture, setEditPicture] = useState('');
  const [editBanner, setEditBanner] = useState('');
  const [editParent, setEditParent] = useState('');
  const [editChildren, setEditChildren] = useState('');
  const [editSupportedKinds, setEditSupportedKinds] = useState('');
  const [editPrivate, setEditPrivate] = useState(false);
  const [editRestricted, setEditRestricted] = useState(false);
  const [editHidden, setEditHidden] = useState(false);
  const [editClosed, setEditClosed] = useState(false);
  const [editLivekit, setEditLivekit] = useState(false);
  const [result, setResult] = useState<GroupPublishResult | null>(null);
  const [busy, setBusy] = useState(false);

  const chooseAction = (next: typeof action) => {
    setAction(next);
    setResult(null);
    if (next === 'edit-metadata' && metadata) {
      setEditName(metadata.name);
      setEditAbout(metadata.about ?? '');
      setEditPicture(metadata.picture ?? '');
      setEditBanner(metadata.banner ?? '');
      setEditParent(metadata.parent ?? '');
      setEditChildren(metadata.children.join(', '));
      setEditSupportedKinds(metadata.supportedKinds === null ? '' : metadata.supportedKinds.join(', '));
      setEditPrivate(metadata.private);
      setEditRestricted(metadata.restricted);
      setEditHidden(metadata.hidden);
      setEditClosed(metadata.closed);
      setEditLivekit(metadata.livekit);
    }
  };

  const run = async (build: () => Nip29Template) => {
    setBusy(true);
    setResult(null);
    try {
      const template = build();
      const next = await publishTemplate(template);
      setResult(next);
    } catch (error) {
      setResult({
        accepted: false,
        message: error instanceof Error ? error.message : 'Invalid moderation form',
        errorKind: 'invalid',
      });
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (action === 'put-user') {
      return run(() => buildPutUserTemplate({
        groupId,
        pubkey,
        roles: roles.split(',').map((role) => role.trim()).filter(Boolean),
        reason,
      }));
    }
    if (action === 'remove-user') {
      return run(() => buildRemoveUserTemplate({ groupId, pubkey, reason }));
    }
    if (action === 'delete-event') {
      return run(() => buildDeleteEventTemplate({ groupId, eventId, reason }));
    }
    if (action === 'create-group') {
      return run(() => buildCreateGroupTemplate({ groupId: newGroupId || groupId, reason }));
    }
    if (action === 'delete-group') {
      return run(() => buildDeleteGroupTemplate({ groupId, reason }));
    }
    if (action === 'create-invite') {
      return run(() => buildCreateInviteTemplate({ groupId, code: inviteCode, reason }));
    }
    if (action === 'update-pin-list') {
      const refs = pinInput.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
        if (line.startsWith('e:')) return { type: 'e' as const, value: line.slice(2).trim() };
        if (line.startsWith('a:')) return { type: 'a' as const, value: line.slice(2).trim() };
        if (/^[0-9a-f]{64}$/i.test(line)) return { type: 'e' as const, value: line };
        return { type: 'a' as const, value: line };
      });
      return run(() => buildUpdatePinListTemplate({ groupId, refs, reason }));
    }
    const childIds = editChildren.split(/[\s,]+/).map((id) => id.trim()).filter(Boolean);
    const rawKinds = editSupportedKinds.trim();
    const parseSupportedKinds = (): number[] | null => {
      if (rawKinds === '') return null;
      if (rawKinds.toLowerCase() === 'none' || rawKinds === '[]') return [];
      return rawKinds.split(/[\s,]+/).filter(Boolean).map((part) => {
        if (!/^\d+$/.test(part)) throw new Error('Supported kinds must be comma separated integers');
        return Number(part);
      });
    };
    return run(() => buildEditMetadataTemplate({
      groupId,
      name: editName,
      about: editAbout,
      picture: editPicture || undefined,
      banner: editBanner || undefined,
      parent: editParent.trim() || null,
      children: childIds,
      supportedKinds: parseSupportedKinds(),
      private: editPrivate,
      restricted: editRestricted,
      hidden: editHidden,
      closed: editClosed,
      livekit: editLivekit,
    }));
  };

  const inputCls = 'w-full bg-muted rounded-lg px-2.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/40';
  const actions: Array<{ id: typeof action; label: string }> = [
    { id: 'put-user', label: 'Put user (9000)' },
    { id: 'remove-user', label: 'Remove user (9001)' },
    { id: 'edit-metadata', label: 'Edit metadata (9002)' },
    { id: 'delete-event', label: 'Delete event (9005)' },
    { id: 'create-group', label: 'Create group (9007)' },
    { id: 'delete-group', label: 'Delete group (9008)' },
    { id: 'create-invite', label: 'Create invite (9009)' },
    { id: 'update-pin-list', label: 'Update pins (9010)' },
  ];

  return (
    <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Shield className="w-4 h-4 text-primary" />
        <h3 className="text-sm font-semibold">Admin moderation</h3>
        <span className="text-[10px] text-muted-foreground">Only shown for pubkeys in the relay{"'"}s kind 39001 admin list</span>
      </div>
      <select
        value={action}
        onChange={(event) => chooseAction(event.target.value as typeof action)}
        className="w-full bg-muted rounded-lg px-2.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
      >
        {actions.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>

      <div className="space-y-2">
        {action === 'put-user' && (
          <>
            <input value={pubkey} onChange={(e) => setPubkey(e.target.value)} placeholder="Target pubkey (64 hex)" className={`${inputCls} font-mono`} />
            <input value={roles} onChange={(e) => setRoles(e.target.value)} placeholder="Roles (comma separated, optional)" className={inputCls} />
          </>
        )}
        {action === 'remove-user' && (
          <input value={pubkey} onChange={(e) => setPubkey(e.target.value)} placeholder="Target pubkey (64 hex)" className={`${inputCls} font-mono`} />
        )}
        {action === 'delete-event' && (
          <input value={eventId} onChange={(e) => setEventId(e.target.value)} placeholder="Event id (64 hex)" className={`${inputCls} font-mono`} />
        )}
        {action === 'create-group' && (
          <input value={newGroupId} onChange={(e) => setNewGroupId(e.target.value)} placeholder={`New group id (defaults to ${groupId})`} className={`${inputCls} font-mono`} />
        )}
        {action === 'delete-group' && (
          <p className="text-xs text-amber-600 dark:text-amber-400">This submits kind 9008 for <span className="font-mono">{groupId}</span>. The relay decides whether to apply it.</p>
        )}
        {action === 'create-invite' && (
          <input value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} placeholder="Invite code" className={inputCls} />
        )}
        {action === 'update-pin-list' && (
          <textarea
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            rows={4}
            placeholder={'One per line: e:<event-id> or a:<kind>:<pubkey>:<d>\nEmpty list clears pins'}
            className={`${inputCls} font-mono`}
          />
        )}
        {action === 'edit-metadata' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Name" className={inputCls} />
            <input value={editParent} onChange={(e) => setEditParent(e.target.value)} placeholder="Parent group id (blank detaches)" className={`${inputCls} font-mono`} />
            <input value={editPicture} onChange={(e) => setEditPicture(e.target.value)} placeholder="Picture https:// URL" className={`${inputCls} font-mono`} />
            <input value={editBanner} onChange={(e) => setEditBanner(e.target.value)} placeholder="Banner https:// URL" className={`${inputCls} font-mono`} />
            <input value={editChildren} onChange={(e) => setEditChildren(e.target.value)} placeholder="Child group ids (comma separated)" className={`${inputCls} font-mono`} />
            <input value={editSupportedKinds} onChange={(e) => setEditSupportedKinds(e.target.value)} placeholder="Supported kinds (blank = all, none = empty tag)" className={`${inputCls} font-mono`} />
            <textarea value={editAbout} onChange={(e) => setEditAbout(e.target.value)} rows={2} placeholder="About" className={`${inputCls} sm:col-span-2`} />
            <div className="flex flex-wrap gap-3 text-xs sm:col-span-2">
              {[
                ['private', editPrivate, setEditPrivate],
                ['restricted', editRestricted, setEditRestricted],
                ['hidden', editHidden, setEditHidden],
                ['closed', editClosed, setEditClosed],
                ['livekit', editLivekit, setEditLivekit],
              ].map(([label, value, setter]) => (
                <label key={String(label)} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={Boolean(value)}
                    onChange={(e) => (setter as (next: boolean) => void)(e.target.checked)}
                  />
                  {String(label)}
                </label>
              ))}
            </div>
          </div>
        )}
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="Optional reason" className={inputCls} />
      </div>

      <ResultNotice result={result} />
      <button
        type="button"
        onClick={() => { void submit(); }}
        disabled={busy}
        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50"
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Settings2 className="w-3.5 h-3.5" />}
        Publish moderation event
      </button>
    </div>
  );
}

function MigrationBanner({
  warning,
  busy,
  onAccept,
}: {
  warning: GroupMigrationWarning;
  busy: boolean;
  onAccept: (warning: GroupMigrationWarning) => void;
}) {
  return (
    <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">
            Group may have moved or been forked
          </p>
          <p className="text-xs text-amber-800/80 dark:text-amber-200/80 break-words mt-0.5">
            <span className="font-mono">{warning.groupId}</span> is listed on{' '}
            <span className="font-mono break-all">{warning.newRelayUrl}</span> by{' '}
            {warning.sources.map((source) => (
              `${shortKey(source.pubkey)} (${source.role})`
            )).join(', ')}.
          </p>
          <p className="text-[11px] text-muted-foreground mt-1">
            Nothing changes automatically. Accepting switches this page to the new relay and updates your own kind 10009 entry if you are logged in.
          </p>
        </div>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => onAccept(warning)}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 text-white text-xs font-semibold disabled:opacity-50"
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
        Accept and switch relay
      </button>
    </div>
  );
}

export default function RelayGroupsPage() {
  const { user, login } = useAppContext();
  const [configuredRelays] = useState<string[]>(() => loadConfiguredRelays());
  const [relayInput, setRelayInput] = useState<string>(() => loadInitialRelay(configuredRelays));
  const [activeRelay, setActiveRelay] = useState<string>(() => normalizeWssRelayUrl(loadInitialRelay(configuredRelays)) ?? '');
  const [relayFormError, setRelayFormError] = useState<string | null>(null);
  const [linkInput, setLinkInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [openLink, setOpenLink] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [messageText, setMessageText] = useState('');
  const [actionResult, setActionResult] = useState<GroupPublishResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [migrationBusy, setMigrationBusy] = useState(false);
  const [migrationResult, setMigrationResult] = useState<GroupPublishResult | null>(null);
  const [pendingMigration, setPendingMigration] = useState<PendingMigration | null>(null);
  const [expectedRelaySelfPubkey, setExpectedRelaySelfPubkey] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const migrationTokenRef = useRef(0);
  const activeMigrationTokenRef = useRef<number | null>(null);
  const startedMigrationTokenRef = useRef<number | null>(null);
  const migrationAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      migrationAbortRef.current?.abort();
      migrationAbortRef.current = null;
    };
  }, []);

  const {
    relayUrl,
    relayError,
    connection,
    connectionError,
    relaySelfPubkey,
    relaySelfMismatch,
    relaySelfUnverified,
    relayInfoError,
    loading,
    groups,
    groupTree,
    myGroups,
    selectedGroupId,
    selectGroup,
    selectedGroup,
    migrationWarnings,
    lastNotice,
    refresh,
    publishTemplate,
    sendMessage,
    joinGroup,
    leaveGroup,
    saveMyGroups,
  } = useRelayGroups({
    relay: activeRelay,
    userPubkey: user?.pubkey ?? null,
    expectedRelaySelfPubkey,
  });

  const firstRootId = groupTree.roots[0]?.groupId ?? groups[0]?.groupId ?? null;

  useEffect(() => {
    if (!selectedGroupId && firstRootId) selectGroup(firstRootId);
  }, [selectedGroupId, firstRootId, selectGroup]);

  const chooseGroup = (groupId: string) => {
    setActionResult(null);
    selectGroup(groupId);
  };

  useEffect(() => {
    if (selectedGroup.messages.length === 0) return;
    messagesEndRef.current?.scrollIntoView({ block: 'end' });
  }, [selectedGroupId, selectedGroup.messages.length]);

  const connectRelay = (input: string, expectedSelf: string | null = null) => {
    const normalized = normalizeWssRelayUrl(input);
    if (!normalized) {
      setRelayFormError('Enter an allowed wss:// relay URL (local and blocklisted relays are rejected)');
      return false;
    }
    setRelayFormError(null);
    setRelayInput(normalized);
    setExpectedRelaySelfPubkey(
      expectedSelf && /^[0-9a-f]{64}$/i.test(expectedSelf) ? expectedSelf.toLowerCase() : null,
    );
    try {
      localStorage.setItem(RELAY_STORAGE_KEY, normalized);
    } catch {
      // ignore storage failures
    }
    if (normalized === activeRelay) {
      refresh();
    } else {
      setActiveRelay(normalized);
    }
    return true;
  };

  const handleOpenLink = () => {
    const parsed = parseGroupReference(linkInput.trim());
    if (!parsed) {
      setLinkError('Invalid NIP-29 group naddr link or invite suffix');
      return;
    }
    setLinkError(null);
    setInviteCode(parsed.invite ?? '');
    setLinkInput('');
    chooseGroup(parsed.groupId);
    connectRelay(parsed.relayUrl, parsed.relaySelfPubkey);
  };

  const runAction = async (label: string, action: () => Promise<GroupPublishResult>) => {
    setBusy(label);
    setActionResult(null);
    try {
      const result = await action();
      setActionResult(result);
      return result;
    } finally {
      setBusy(null);
    }
  };

  const expectedSelfBlocked = expectedRelaySelfPubkey !== null && relaySelfPubkey !== expectedRelaySelfPubkey;
  const writesAllowed = !expectedSelfBlocked && !relaySelfMismatch && !relaySelfUnverified;

  const handleJoin = () => {
    if (!selectedGroupId || !writesAllowed) return;
    void runAction('join', () => joinGroup(selectedGroupId, inviteCode.trim() || undefined));
  };

  const handleLeave = () => {
    if (!selectedGroupId || !writesAllowed) return;
    void runAction('leave', () => leaveGroup(selectedGroupId));
  };

  const handleSend = async () => {
    if (!selectedGroupId || !messageText.trim() || !writesAllowed) return;
    const result = await runAction('send', () => sendMessage(selectedGroupId, messageText));
    if (result.accepted) setMessageText('');
  };

  const handleAcceptMigration = (warning: GroupMigrationWarning) => {
    const normalizedRelay = normalizeWssRelayUrl(warning.newRelayUrl);
    if (!normalizedRelay) {
      setMigrationResult({
        accepted: false,
        message: 'Migration relay URL is not an allowed wss:// relay',
        errorKind: 'invalid',
      });
      return;
    }
    let entries: GroupListEntry[];
    try {
      entries = mergeGroupListEntryForRelay(myGroups, {
        groupId: warning.groupId,
        relayUrl: normalizedRelay,
      });
    } catch (error) {
      setMigrationResult({
        accepted: false,
        message: error instanceof Error ? error.message : 'Could not prepare group migration',
        errorKind: 'invalid',
      });
      return;
    }
    setMigrationResult(null);
    chooseGroup(warning.groupId);
    connectRelay(normalizedRelay);
    if (!user) {
      activeMigrationTokenRef.current = null;
      setMigrationBusy(false);
      setPendingMigration(null);
      setMigrationResult({
        accepted: false,
        message: `Switched to ${normalizedRelay}, but kind 10009 was not updated because you are not logged in`,
        errorKind: 'signer',
      });
      return;
    }
    migrationAbortRef.current?.abort();
    migrationAbortRef.current = null;
    const token = ++migrationTokenRef.current;
    activeMigrationTokenRef.current = token;
    setPendingMigration({ warning, entries, relayUrl: normalizedRelay, token });
    setMigrationBusy(true);
  };

  // One timeout lives for the whole pendingMigration lifecycle; connection
  // changes do not clear it.
  useEffect(() => {
    if (!pendingMigration) return;
    const token = pendingMigration.token;
    let cancelled = false;
    const timeout = setTimeout(() => {
      if (cancelled || activeMigrationTokenRef.current !== token) return;
      migrationAbortRef.current?.abort();
      migrationAbortRef.current = null;
      activeMigrationTokenRef.current = null;
      setMigrationResult({
        accepted: false,
        message: `Timed out waiting for ${pendingMigration.relayUrl} and saving kind 10009; migration was not committed`,
        errorKind: 'timeout',
      });
      setPendingMigration(null);
      setMigrationBusy(false);
    }, 12000);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [pendingMigration]);

  useEffect(() => {
    if (!pendingMigration) return;
    if (relayUrl !== pendingMigration.relayUrl) return;
    if (connection !== 'disconnected' && connection !== 'error' && connection !== 'invalid') return;
    const token = pendingMigration.token;
    const failedConnection = connection;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || activeMigrationTokenRef.current !== token) return;
      migrationAbortRef.current?.abort();
      migrationAbortRef.current = null;
      activeMigrationTokenRef.current = null;
      setMigrationResult({
        accepted: false,
        message: `Could not connect to ${pendingMigration.relayUrl} (${failedConnection}); kind 10009 was not updated`,
        errorKind: failedConnection === 'error' ? 'connection' : 'offline',
      });
      setPendingMigration(null);
      setMigrationBusy(false);
    });
    return () => {
      cancelled = true;
    };
  }, [pendingMigration, relayUrl, connection]);

  useEffect(() => {
    if (!pendingMigration) return;
    if (!relayUrl || relayUrl !== pendingMigration.relayUrl || connection !== 'connected') return;
    const inFlight = pendingMigration;
    if (startedMigrationTokenRef.current === inFlight.token) return;
    startedMigrationTokenRef.current = inFlight.token;
    migrationAbortRef.current?.abort();
    const controller = new AbortController();
    migrationAbortRef.current = controller;
    const isCurrent = () => !controller.signal.aborted
      && mountedRef.current
      && activeMigrationTokenRef.current === inFlight.token;
    void (async () => {
      try {
        const result = await saveMyGroups(inFlight.entries, { signal: controller.signal });
        if (!isCurrent()) return;
        activeMigrationTokenRef.current = null;
        if (result.accepted) {
          setMigrationResult({
            ...result,
            message: `Switched to ${inFlight.relayUrl} and saved kind 10009 for ${inFlight.warning.groupId}. ${result.message}`,
          });
        } else {
          setMigrationResult(result);
        }
        setPendingMigration(null);
        setMigrationBusy(false);
      } catch (error) {
        if (!isCurrent()) return;
        activeMigrationTokenRef.current = null;
        setMigrationResult({
          accepted: false,
          message: error instanceof Error ? error.message : 'Could not save kind 10009 after migration',
          errorKind: 'connection',
        });
        setPendingMigration(null);
        setMigrationBusy(false);
      } finally {
        if (migrationAbortRef.current === controller) {
          migrationAbortRef.current = null;
        }
        if (startedMigrationTokenRef.current === inFlight.token) {
          startedMigrationTokenRef.current = null;
        }
      }
    })();
  }, [pendingMigration, relayUrl, connection, saveMyGroups]);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((current) => current === key ? null : current), 1500);
    } catch {
      // clipboard may be unavailable; keep link visible for manual copy
    }
  };

  const groupLink = useMemo(() => {
    if (!selectedGroupId || !relayUrl || !relaySelfPubkey) return null;
    try {
      return buildGroupReference({
        groupId: selectedGroupId,
        relaySelfPubkey,
        relayUrl,
        ...(inviteCode.trim() ? { invite: inviteCode.trim() } : {}),
      });
    } catch {
      return null;
    }
  }, [selectedGroupId, relayUrl, relaySelfPubkey, inviteCode]);

  const metadata = selectedGroup.metadata;
  const connectionLabel = connection === 'connected'
    ? 'Connected'
    : connection === 'connecting'
      ? 'Connecting...'
      : connection === 'invalid'
        ? 'Invalid relay'
        : connection === 'disconnected'
          ? 'Disconnected'
          : connection === 'error'
            ? 'Connection error'
            : 'Idle';

  const selectValue = configuredRelays.includes(relayInput) ? relayInput : '';
  const canSend = Boolean(user) && !busy && writesAllowed && messageText.trim().length > 0
    && !(metadata?.restricted && !selectedGroup.membership.isMember);

  return (
    <div>
      <div className="sticky top-0 lg:top-0 z-10 bg-background/80 backdrop-blur-md border-b border-border px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-bold flex items-center gap-2">
              <Hash className="w-5 h-5 text-primary" /> Relay Groups
            </h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              NIP-29 relay-hosted groups on one pinned wss relay. Separate from Community Spaces (NIP-72) and MLS Groups; data is never converted between them.
            </p>
          </div>
          <button
            type="button"
            onClick={refresh}
            title="Refresh relay connection"
            className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading || connection === 'connecting' ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="p-4 max-w-6xl space-y-4">
        <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <select
              value={selectValue}
              onChange={(event) => {
                const value = event.target.value;
                if (!value) return;
                setRelayInput(value);
                connectRelay(value);
              }}
              className="sm:w-56 bg-muted rounded-xl px-3 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
            >
              <option value="">Configured relays...</option>
              {configuredRelays.map((url) => <option key={url} value={url}>{url}</option>)}
            </select>
            <input
              value={relayInput}
              onChange={(event) => setRelayInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') connectRelay(relayInput); }}
              placeholder="wss://relay.example.com"
              spellCheck={false}
              className="flex-1 min-w-0 bg-muted rounded-xl px-3 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <button
              type="button"
              onClick={() => connectRelay(relayInput)}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
            >
              <Radio className="w-3.5 h-3.5" /> Connect
            </button>
          </div>
          {(relayFormError || relayError) && (
            <p className="text-xs text-red-500">{relayFormError || relayError}</p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${
                connection === 'connected' ? 'bg-emerald-500'
                  : connection === 'connecting' ? 'bg-amber-400 animate-pulse'
                    : connection === 'disconnected' || connection === 'error' ? 'bg-red-500' : 'bg-muted-foreground/30'
              }`} />
              {connectionLabel}
            </span>
            {relayUrl && <span className="font-mono break-all">{relayUrl}</span>}
            {relaySelfPubkey && <span>relay self: <span className="font-mono">{shortKey(relaySelfPubkey)}</span></span>}
            {connectionError && <span className="text-red-500">{connectionError}</span>}
          </div>
          {relayInfoError && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{relayInfoError}</span>
            </div>
          )}
          {relaySelfUnverified && expectedRelaySelfPubkey && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Waiting for this relay{"'"}s NIP-11 self pubkey to verify the group naddr (expected{' '}
                <span className="font-mono">{shortKey(expectedRelaySelfPubkey)}</span>) before enabling join, send or moderation writes.
              </span>
            </div>
          )}
          {relaySelfMismatch && expectedRelaySelfPubkey && (
            <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Relay NIP-11 self pubkey <span className="font-mono">{shortKey(relaySelfPubkey)}</span> does not match the group naddr pubkey{' '}
                <span className="font-mono">{shortKey(expectedRelaySelfPubkey)}</span>. Join, send and moderation writes are disabled; reading remains available.
              </span>
            </div>
          )}

          <div className="border-t border-border pt-3">
            <button
              type="button"
              onClick={() => setOpenLink((value) => !value)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <Link2 className="w-3.5 h-3.5" /> Open group naddr / invite link
              {openLink ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            {openLink && (
              <div className="mt-2 space-y-2">
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    value={linkInput}
                    onChange={(event) => setLinkInput(event.target.value)}
                    placeholder="naddr1...?invite=code"
                    spellCheck={false}
                    className="flex-1 min-w-0 bg-muted rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  <button
                    type="button"
                    onClick={handleOpenLink}
                    className="px-3 py-2 rounded-xl border border-border text-xs font-semibold hover:bg-muted"
                  >
                    Open
                  </button>
                </div>
                {linkError && <p className="text-xs text-red-500">{linkError}</p>}
                <p className="text-[11px] text-muted-foreground">
                  The naddr kind must be 39000. Its relay hint is validated with relayPolicy before switching.
                </p>
              </div>
            )}
          </div>
        </div>

        {migrationWarnings.length > 0 && (
          <div className="space-y-2">
            {migrationWarnings.slice(0, 5).map((warning) => (
              <MigrationBanner
                key={`${warning.groupId}\n${warning.newRelayUrl}`}
                warning={warning}
                busy={migrationBusy}
                onAccept={(item) => { handleAcceptMigration(item); }}
              />
            ))}
          </div>
        )}
        {pendingMigration && (
          <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/50 p-3 text-xs text-muted-foreground">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            Switching to <span className="font-mono break-all">{pendingMigration.relayUrl}</span> and saving updated kind 10009 for{' '}
            <span className="font-mono">{pendingMigration.warning.groupId}</span>...
          </div>
        )}
        {migrationResult && <ResultNotice result={migrationResult} />}

        {lastNotice && (
          <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/50 p-3 text-xs text-muted-foreground">
            <Info className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{lastNotice}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[320px_minmax(0,1fr)] gap-4 items-start">
          <aside className="space-y-4">
            <div className="rounded-2xl border border-border bg-card p-3">
              <div className="flex items-center justify-between mb-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Groups on this relay
                </h2>
                <span className="text-[10px] text-muted-foreground">{groups.length}</span>
              </div>
              {loading && groups.length === 0 ? (
                <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading kind 39000 metadata...
                </div>
              ) : groups.length === 0 ? (
                <p className="text-xs text-muted-foreground py-3">
                  No group metadata discovered from the relay{"'"}s kind 39000 events.
                </p>
              ) : (
                <GroupTree
                  nodes={groupTree.roots}
                  selectedId={selectedGroupId}
                  onSelect={(groupId) => chooseGroup(groupId)}
                />
              )}
              {groupTree.orphans.length > 0 && (
                <p className="text-[10px] text-muted-foreground mt-2">
                  {groupTree.orphans.length} group(s) reference a missing parent and are shown as roots.
                </p>
              )}
              {groupTree.cycles.length > 0 && (
                <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1">
                  Broken parent cycle detected for {groupTree.cycles.join(', ')}.
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-border bg-card p-3">
              <div className="flex items-center justify-between mb-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  My groups (kind 10009)
                </h2>
                <span className="text-[10px] text-muted-foreground">{myGroups.length}</span>
              </div>
              {!user ? (
                <p className="text-xs text-muted-foreground py-2">Log in to load your NIP-51 kind 10009 group list.</p>
              ) : myGroups.length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">No groups in your kind 10009 list on this relay.</p>
              ) : (
                <div className="space-y-1">
                  {myGroups.map((entry) => {
                    const current = entry.relayUrl === relayUrl;
                    return (
                      <div
                        key={`${entry.groupId}\n${entry.relayUrl}`}
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (!current) {
                              if (!connectRelay(entry.relayUrl)) return;
                            }
                            chooseGroup(entry.groupId);
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="text-xs font-medium truncate">{entry.name || entry.groupId}</p>
                          <p className="text-[10px] text-muted-foreground font-mono truncate">
                            {current ? entry.groupId : entry.relayUrl}
                          </p>
                        </button>
                        {!current && (
                          <span className="text-[9px] font-semibold uppercase text-amber-600 dark:text-amber-400">other relay</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>

          <section className="min-w-0 space-y-4">
            {!selectedGroupId ? (
              <div className="rounded-2xl border border-border bg-card p-8 text-center">
                <Hash className="w-10 h-10 text-muted-foreground/25 mx-auto mb-3" />
                <p className="text-sm font-medium">Select a relay group</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Groups are discovered from kind 39000 events signed by this relay{"'"}s NIP-11 self pubkey.
                </p>
              </div>
            ) : (
              <>
                <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="text-base font-bold break-words">{metadata?.name || selectedGroupId}</h2>
                      <p className="text-[11px] text-muted-foreground font-mono break-all">{selectedGroupId}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => { void copyText(selectedGroupId, 'group-id'); }}
                        title="Copy group id"
                        className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground"
                      >
                        {copied === 'group-id' ? <CheckCircle className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                      {groupLink && (
                        <button
                          type="button"
                          onClick={() => { void copyText(groupLink, 'group-link'); }}
                          title="Copy naddr group link"
                          className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground"
                        >
                          {copied === 'group-link' ? <CheckCircle className="w-3.5 h-3.5 text-emerald-500" /> : <Link2 className="w-3.5 h-3.5" />}
                        </button>
                      )}
                    </div>
                  </div>

                  {metadata ? (
                    <>
                      <div className="flex flex-wrap gap-1.5">
                        {metadata.private && <MetadataBadge tone="lock"><Lock className="w-2.5 h-2.5" /> private</MetadataBadge>}
                        {metadata.restricted && <MetadataBadge tone="lock">restricted</MetadataBadge>}
                        {metadata.hidden && <MetadataBadge>hidden</MetadataBadge>}
                        {metadata.closed && <MetadataBadge tone="warn">closed</MetadataBadge>}
                        {metadata.livekit && <MetadataBadge>livekit</MetadataBadge>}
                        <MetadataBadge>kind {metadata.kind}</MetadataBadge>
                        {metadata.supportedKinds !== null && (
                          <MetadataBadge>
                            kinds: {metadata.supportedKinds.length ? metadata.supportedKinds.join(', ') : 'none (AV only)'}
                          </MetadataBadge>
                        )}
                      </div>
                      {metadata.about && (
                        <p className="text-xs text-muted-foreground whitespace-pre-wrap break-words">{metadata.about}</p>
                      )}
                      {metadata.picture && (
                        <img
                          src={metadata.picture}
                          alt={`${metadata.name} picture`}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="max-h-40 rounded-xl border border-border object-cover"
                        />
                      )}
                      <div className="flex flex-wrap gap-2 text-[11px]">
                        {metadata.parent && (
                          <button
                            type="button"
                            onClick={() => chooseGroup(metadata.parent as string)}
                            className="px-2 py-1 rounded-lg bg-muted hover:bg-muted/70 text-muted-foreground"
                          >
                            Parent: <span className="font-mono">{metadata.parent}</span>
                          </button>
                        )}
                        {selectedGroup.subgroups.map((node) => (
                          <button
                            key={node.groupId}
                            type="button"
                            onClick={() => chooseGroup(node.groupId)}
                            className="px-2 py-1 rounded-lg bg-muted hover:bg-muted/70 text-muted-foreground"
                          >
                            Subgroup: <span className="font-mono">{node.groupId}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      No verified kind 39000 metadata for this group from the relay self pubkey. Chat and moderation events still require a verified relay.
                    </p>
                  )}

                  <div className="rounded-xl bg-muted/40 border border-border p-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {user ? (
                        <>
                          {selectedGroup.membership.isMember ? (
                            <MetadataBadge tone="lock">
                              <Users className="w-2.5 h-2.5" /> Member
                              {selectedGroup.membership.roles.length > 0 ? ` (${selectedGroup.membership.roles.join(', ')})` : ''}
                            </MetadataBadge>
                          ) : (
                            <MetadataBadge>Not a member</MetadataBadge>
                          )}
                          {selectedGroup.membership.latestKind === 9001 && (
                            <span className="text-[10px] text-muted-foreground">Newest 9001 removal wins over older 9000</span>
                          )}
                          {selectedGroup.isAdmin && (
                            <MetadataBadge tone="lock"><Shield className="w-2.5 h-2.5" /> Admin in 39001</MetadataBadge>
                          )}
                        </>
                      ) : (
                        <span className="text-muted-foreground">Log in to check membership and interact.</span>
                      )}
                    </div>
                    {user ? (
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          value={inviteCode}
                          onChange={(event) => setInviteCode(event.target.value)}
                          placeholder="Invite code (optional, for closed groups)"
                          className="flex-1 min-w-0 bg-background rounded-lg px-2.5 py-1.5 text-xs font-mono border border-border focus:outline-none focus:ring-2 focus:ring-primary/40"
                        />
                        {selectedGroup.membership.isMember ? (
                          <button
                            type="button"
                            onClick={handleLeave}
                            disabled={busy !== null || !writesAllowed}
                            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 text-red-600 dark:text-red-400 text-xs font-semibold hover:bg-red-500/10 disabled:opacity-50"
                          >
                            {busy === 'leave' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogOut className="w-3.5 h-3.5" />}
                            Request to leave (9022)
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={handleJoin}
                            disabled={busy !== null || !writesAllowed}
                            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50"
                          >
                            {busy === 'join' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
                            Request to join (9021)
                          </button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => { void login(); }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold"
                      >
                        <LogIn className="w-3.5 h-3.5" /> Log in with Nostr
                      </button>
                    )}
                    <ResultNotice result={actionResult} />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl border border-border p-3">
                      <h3 className="font-semibold flex items-center gap-1.5 mb-1.5">
                        <Shield className="w-3.5 h-3.5 text-primary" /> Admins (39001)
                      </h3>
                      {selectedGroup.admins?.admins.length ? (
                        <div className="space-y-1">
                          {selectedGroup.admins.admins.map((admin) => (
                            <div key={admin.pubkey} className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[11px] truncate" title={admin.pubkey}>{shortKey(admin.pubkey)}</span>
                              <span className="text-[10px] text-muted-foreground text-right">
                                {admin.roles.length ? admin.roles.join(', ') : 'no roles'}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-muted-foreground">Not published by relay.</p>
                      )}
                    </div>
                    <div className="rounded-xl border border-border p-3">
                      <h3 className="font-semibold flex items-center gap-1.5 mb-1.5">
                        <Users className="w-3.5 h-3.5 text-primary" /> Members (39002)
                      </h3>
                      {selectedGroup.members?.members.length ? (
                        <div className="space-y-1">
                          {selectedGroup.members.members.slice(0, 12).map((member) => (
                            <p key={member} className="font-mono text-[11px] truncate" title={member}>{shortKey(member)}</p>
                          ))}
                          {selectedGroup.members.members.length > 12 && (
                            <p className="text-[10px] text-muted-foreground">
                              +{selectedGroup.members.members.length - 12} more (relay may publish a subset)
                            </p>
                          )}
                        </div>
                      ) : (
                        <p className="text-muted-foreground">Not published by relay.</p>
                      )}
                    </div>
                    <div className="rounded-xl border border-border p-3">
                      <h3 className="font-semibold flex items-center gap-1.5 mb-1.5">
                        <Settings2 className="w-3.5 h-3.5 text-primary" /> Roles (39003)
                      </h3>
                      {selectedGroup.roles?.roles.length ? (
                        <div className="space-y-1">
                          {selectedGroup.roles.roles.map((role) => (
                            <p key={role.name}>
                              <span className="font-semibold">{role.name}</span>
                              {role.description && <span className="text-muted-foreground"> - {role.description}</span>}
                            </p>
                          ))}
                        </div>
                      ) : (
                        <p className="text-muted-foreground">Not published by relay.</p>
                      )}
                    </div>
                    <div className="rounded-xl border border-border p-3">
                      <h3 className="font-semibold flex items-center gap-1.5 mb-1.5">
                        <Pin className="w-3.5 h-3.5 text-primary" /> Pinned events (39005)
                      </h3>
                      {selectedGroup.pins?.refs.length ? (
                        <div className="space-y-1">
                          {selectedGroup.pins.refs.slice(0, 12).map((ref, index) => (
                            <p key={`${ref.type}-${ref.value}-${index}`} className="font-mono text-[10px] break-all text-muted-foreground">
                              {ref.type}:{ref.value}
                            </p>
                          ))}
                        </div>
                      ) : (
                        <p className="text-muted-foreground">No pinned events.</p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold flex items-center gap-1.5">
                      <MessageCircle className="w-4 h-4 text-primary" /> Group chat (kind 9)
                    </h3>
                    <span className="text-[10px] text-muted-foreground">{selectedGroup.messages.length} messages</span>
                  </div>

                  <div className="rounded-xl border border-border bg-background/60 p-3 max-h-[55vh] min-h-[200px] overflow-y-auto space-y-3">
                    {selectedGroup.messages.length === 0 ? (
                      <p className="text-xs text-muted-foreground text-center py-10">
                        {loading ? 'Loading group messages...' : 'No messages seen from this relay yet.'}
                      </p>
                    ) : (
                      selectedGroup.messages.map((message) => (
                        <div key={message.id} className={`flex ${user && message.pubkey === user.pubkey.toLowerCase() ? 'justify-end' : 'justify-start'}`}>
                          <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${
                            user && message.pubkey === user.pubkey.toLowerCase()
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-muted text-foreground'
                          }`}>
                            <div className="flex items-center gap-2 text-[10px] opacity-70 mb-0.5">
                              <span className="font-mono">{shortKey(message.pubkey)}</span>
                              <span>{timeAgo(message.createdAt)}</span>
                              {message.previousRefs.length > 0 && (
                                <span title={message.previousRefs.join(', ')}>refs: {message.previousRefs.length}</span>
                              )}
                            </div>
                            <p className="whitespace-pre-wrap break-words">{message.content}</p>
                          </div>
                        </div>
                      ))
                    )}
                    <div ref={messagesEndRef} />
                  </div>

                  {metadata?.supportedKinds && metadata.supportedKinds.length > 0 && !metadata.supportedKinds.includes(9) && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      This group{"'"}s 39000 supported_kinds does not list kind 9; the relay may reject chat messages.
                    </p>
                  )}
                  {metadata?.restricted && !selectedGroup.membership.isMember && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      This group is restricted. Only members with a newest kind 9000 can write.
                    </p>
                  )}

                  <div className="space-y-2">
                    <textarea
                      value={messageText}
                      onChange={(event) => setMessageText(event.target.value)}
                      rows={3}
                      maxLength={MAX_NIP29_MESSAGE_CONTENT}
                      disabled={!user || !writesAllowed}
                      placeholder={user
                        ? writesAllowed ? 'Write a message to this group...' : 'Writes disabled until the relay self pubkey is verified'
                        : 'Log in to send group messages'}
                      className="w-full bg-muted rounded-xl px-3 py-2.5 text-sm resize-y focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-60"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] text-muted-foreground">
                        Timeline references are added from recent relay events excluding your own.
                      </span>
                      <button
                        type="button"
                        onClick={() => { void handleSend(); }}
                        disabled={!canSend}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40 shrink-0"
                      >
                        {busy === 'send' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                        Send
                      </button>
                    </div>
                    {actionResult && actionResult.errorKind !== null && busy !== 'send' && (
                      <ResultNotice result={actionResult} />
                    )}
                  </div>
                </div>

                {user && selectedGroup.isAdmin && selectedGroupId && writesAllowed && (
                  <AdminModerationPanel
                    key={selectedGroupId}
                    groupId={selectedGroupId}
                    metadata={metadata}
                    publishTemplate={publishTemplate}
                  />
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
