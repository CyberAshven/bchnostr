import React, { useMemo, useState } from 'react';
import {
  CheckCircle2, KeyRound, Loader2, LogIn, LogOut, RefreshCw, Server, Shield, Terminal,
} from 'lucide-react';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrPublish, getRelays } from '../hooks/useNostrPublish';
import { useNostrQuery } from '../hooks/useNostrQuery';
import { fetchRelayInfo, type RelayInfo } from '../lib/nip11';
import {
  NIP43_ADD_MEMBER_KIND,
  NIP43_MEMBERS_ALT_KIND,
  NIP43_MEMBERS_KIND,
  NIP43_REMOVE_MEMBER_KIND,
  NIP43_ROLE_KIND,
  buildNip43JoinRequestTemplate,
  buildNip43LeaveRequestTemplate,
  currentRelayMembers,
  parseRelayMemberChange,
  parseRelayMembershipList,
  parseRelayRole,
  relaySupportsNip43,
  type RelayMemberChange,
} from '../lib/nip43';
import {
  nip86HttpUrl,
  nip86Rpc,
  parseNip86Methods,
  type Nip86Signer,
} from '../lib/nip86';

type WindowNostrSigner = Nip86Signer;

function getWindowSigner(): WindowNostrSigner | null {
  const signer = (window as unknown as {
    nostr?: { getPublicKey?: () => Promise<string>; signEvent?: Nip86Signer['signEvent'] };
  }).nostr;
  if (!signer?.getPublicKey || !signer.signEvent) return null;
  return {
    getPublicKey: signer.getPublicKey,
    signEvent: signer.signEvent,
  };
}

function shortHex(value: string): string {
  return value.length > 16 ? `${value.slice(0, 10)}...${value.slice(-6)}` : value;
}

export default function RelayAccessPage() {
  const { user } = useAppContext();
  const { publish } = useNostrPublish();
  const configured = getRelays();
  const [relayInput, setRelayInput] = useState(configured[0] || '');
  const [activeRelay, setActiveRelay] = useState(configured[0] || '');
  const [info, setInfo] = useState<RelayInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [claim, setClaim] = useState('');
  const [accessStatus, setAccessStatus] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);

  const [methods, setMethods] = useState<string[]>([]);
  const [methodName, setMethodName] = useState('supportedmethods');
  const [paramsText, setParamsText] = useState('[]');
  const [rpcResult, setRpcResult] = useState<string | null>(null);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [rpcBusy, setRpcBusy] = useState(false);

  const relaySelf = useMemo(() => {
    const self = info?.self;
    return typeof self === 'string' && /^[0-9a-f]{64}$/i.test(self) ? self.toLowerCase() : null;
  }, [info]);

  const { events, refetch } = useNostrQuery({
    filters: relaySelf
      ? [{
          kinds: [NIP43_ROLE_KIND, NIP43_MEMBERS_KIND, NIP43_MEMBERS_ALT_KIND, NIP43_ADD_MEMBER_KIND, NIP43_REMOVE_MEMBER_KIND],
          authors: [relaySelf],
          limit: 500,
        }]
      : [],
    enabled: Boolean(relaySelf),
    allRelays: true,
    extraRelays: activeRelay ? [activeRelay] : undefined,
  });

  const roles = useMemo(() => {
    if (!relaySelf) return [];
    return events
      .map((event) => parseRelayRole(event, relaySelf))
      .filter((role): role is NonNullable<typeof role> => Boolean(role))
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || a.id.localeCompare(b.id));
  }, [events, relaySelf]);

  const membership = useMemo(() => {
    if (!relaySelf) return null;
    const lists = events
      .map((event) => parseRelayMembershipList(event, relaySelf))
      .filter((list): list is NonNullable<typeof list> => Boolean(list))
      .sort((a, b) => b.createdAt - a.createdAt);
    const changes = events
      .map((event) => parseRelayMemberChange(event, relaySelf))
      .filter((change): change is RelayMemberChange => Boolean(change));
    const latest = lists[0] || null;
    return {
      list: latest,
      members: currentRelayMembers(latest, changes),
      changes: changes.sort((a, b) => b.createdAt - a.createdAt),
    };
  }, [events, relaySelf]);

  const loadRelay = async () => {
    const target = relayInput.trim();
    if (!target) return;
    setActiveRelay(target);
    setInfo(null);
    setInfoError(null);
    setAccessStatus(null);
    setAccessError(null);
    setLoadingInfo(true);
    try {
      const fetched = await fetchRelayInfo(target, true);
      setInfo(fetched);
    } catch (err) {
      setInfoError(err instanceof Error ? err.message : 'Could not load NIP-11 relay information');
    } finally {
      setLoadingInfo(false);
    }
  };

  const sendAccessEvent = async (kind: 'join' | 'leave') => {
    setAccessStatus(null);
    setAccessError(null);
    if (!activeRelay) {
      setAccessError('Load a relay first');
      return;
    }
    try {
      const template = kind === 'join'
        ? buildNip43JoinRequestTemplate(claim)
        : buildNip43LeaveRequestTemplate();
      await publish(template, { relays: [activeRelay] });
      setAccessStatus(kind === 'join' ? 'Join request published to relay' : 'Leave request published to relay');
      if (kind === 'join') setClaim('');
      refetch();
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : 'Could not publish NIP-43 request');
    }
  };

  const runRpc = async (method: string, params: unknown[]): Promise<unknown> => {
    const signer = getWindowSigner();
    if (!signer) throw new Error('No Nostr signer available for NIP-86');
    return nip86Rpc(activeRelay, method, params, signer);
  };

  const loadMethods = async () => {
    setRpcBusy(true);
    setRpcError(null);
    setRpcResult(null);
    try {
      const result = await runRpc('supportedmethods', []);
      const list = parseNip86Methods(result);
      setMethods(list);
      setRpcResult(JSON.stringify(result, null, 2));
      if (list.length > 0 && !list.includes(methodName)) setMethodName(list[0]);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'NIP-86 request failed');
    } finally {
      setRpcBusy(false);
    }
  };

  const submitRpc = async (e: React.FormEvent) => {
    e.preventDefault();
    setRpcBusy(true);
    setRpcError(null);
    setRpcResult(null);
    try {
      let params: unknown;
      try {
        params = JSON.parse(paramsText || '[]');
      } catch {
        throw new Error('Params must be valid JSON array');
      }
      if (!Array.isArray(params)) throw new Error('Params must be a JSON array');
      const result = await runRpc(methodName, params);
      setRpcResult(JSON.stringify(result, null, 2));
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'NIP-86 request failed');
    } finally {
      setRpcBusy(false);
    }
  };

  const nip43 = relaySupportsNip43(info?.supported_nips);
  const nip86Https = (() => {
    try { return nip86HttpUrl(activeRelay); } catch { return null; }
  })();

  return (
    <div>
      <div className="sticky top-0 z-10 border-b border-border bg-background/80 px-4 py-3 backdrop-blur-md">
        <h1 className="flex items-center gap-2 text-lg font-bold">
          <Server className="h-5 w-5 text-primary" /> Relay Access &amp; Management
        </h1>
        <p className="mt-0.5 text-[11px] text-muted-foreground">NIP-43 relay membership and NIP-86 JSON-RPC admin tools</p>
      </div>

      <div className="mx-auto max-w-3xl space-y-4 p-4">
        <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
          <label className="block text-xs font-semibold">Relay URL</label>
          <div className="flex flex-wrap gap-2">
            <input
              value={relayInput}
              onChange={(e) => setRelayInput(e.target.value)}
              placeholder="wss://relay.example.com"
              className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <button
              type="button"
              onClick={() => void loadRelay()}
              disabled={loadingInfo || !relayInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loadingInfo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Load relay
            </button>
          </div>
          {infoError && <p className="text-xs text-red-500">{infoError}</p>}
          {info && (
            <div className="grid gap-2 rounded-xl bg-muted/40 p-3 text-[11px] sm:grid-cols-2">
              <p><span className="text-muted-foreground">Name:</span> {String(info.name || 'Unnamed relay')}</p>
              <p><span className="text-muted-foreground">NIP-11 self:</span> {relaySelf ? <span className="font-mono">{shortHex(relaySelf)}</span> : 'not advertised'}</p>
              <p className="sm:col-span-2">
                <span className="text-muted-foreground">Supported NIPs:</span>{' '}
                {(info.supported_nips || []).join(', ') || 'none listed'}
              </p>
              <p>
                <span className="text-muted-foreground">NIP-43 access:</span>{' '}
                {nip43 ? <span className="text-emerald-600">advertised</span> : <span className="text-muted-foreground">not advertised</span>}
              </p>
              <p className="truncate">
                <span className="text-muted-foreground">NIP-86 endpoint:</span> {nip86Https || 'unavailable'}
              </p>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-bold">NIP-43 Relay Access</h2>
          </div>
          {!relaySelf && <p className="text-xs text-muted-foreground">Load a relay whose NIP-11 document advertises a self pubkey to read roles and membership.</p>}
          {relaySelf && (
            <>
              {roles.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold">Roles</p>
                  <div className="flex flex-wrap gap-1.5">
                    {roles.map((role) => (
                      <span key={role.id} className="rounded-lg border border-border bg-muted/40 px-2 py-1 text-[11px]">
                        <span className="font-semibold">{role.label || role.id}</span>
                        {role.description && <span className="text-muted-foreground"> · {role.description}</span>}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <p className="text-xs font-semibold">Members ({membership?.members.length || 0})</p>
                {membership && membership.members.length > 0 ? (
                  <div className="max-h-48 space-y-1 overflow-auto">
                    {membership.members.map((member) => (
                      <div key={member.pubkey} className="flex items-center gap-2 text-[11px]">
                        <span className="font-mono">{shortHex(member.pubkey)}</span>
                        {member.roles.length > 0 && <span className="text-muted-foreground">{member.roles.join(', ')}</span>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">No membership list found from this relay.</p>
                )}
              </div>
              {nip43 ? (
                user ? (
                  <div className="grid gap-2 border-t border-border pt-3 sm:grid-cols-[1fr_auto_auto]">
                    <input
                      value={claim}
                      onChange={(e) => setClaim(e.target.value)}
                      placeholder="Invite claim code"
                      className="rounded-lg bg-muted px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                    <button
                      type="button"
                      onClick={() => void sendAccessEvent('join')}
                      disabled={!claim.trim()}
                      className="inline-flex items-center justify-center gap-1 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50"
                    >
                      <LogIn className="h-3.5 w-3.5" /> Join request
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendAccessEvent('leave')}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <LogOut className="h-3.5 w-3.5" /> Leave
                    </button>
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">Log in to send a NIP-43 join or leave request.</p>
                )
              ) : (
                <p className="text-[11px] text-muted-foreground">This relay does not advertise NIP-43 in supported_nips; join and leave requests are disabled.</p>
              )}
              {accessStatus && <p className="text-xs text-emerald-600 flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5" /> {accessStatus}</p>}
              {accessError && <p className="text-xs text-red-500">{accessError}</p>}
            </>
          )}
        </section>

        <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-bold">NIP-86 Relay Management API</h2>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Signed with a NIP-98 kind 27235 request (payload hash required). Only use on relays you administer.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void loadMethods()}
              disabled={rpcBusy || !activeRelay}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
            >
              {rpcBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
              Load supported methods
            </button>
            {methods.length > 0 && (
              <span className="self-center text-[10px] text-muted-foreground">{methods.join(', ')}</span>
            )}
          </div>
          <form onSubmit={submitRpc} className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-[minmax(0,220px)_1fr]">
              <input
                list="nip86-methods"
                value={methodName}
                onChange={(e) => setMethodName(e.target.value)}
                placeholder="Method name"
                className="rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <datalist id="nip86-methods">
                {methods.map((method) => <option key={method} value={method} />)}
              </datalist>
              <input
                value={paramsText}
                onChange={(e) => setParamsText(e.target.value)}
                placeholder='Params JSON, e.g. ["<pubkey>", "reason"]'
                className="rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={rpcBusy || !methodName.trim() || !activeRelay}
                className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                Send JSON-RPC
              </button>
              <span className="text-[10px] text-muted-foreground font-mono truncate">{activeRelay ? nip86HttpUrl(activeRelay) || activeRelay : ''}</span>
            </div>
          </form>
          {rpcError && <p className="rounded-lg bg-red-500/10 p-2 text-xs text-red-500">{rpcError}</p>}
          {rpcResult !== null && (
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/50 p-2 font-mono text-[11px]">{rpcResult}</pre>
          )}
        </section>
      </div>
    </div>
  );
}
