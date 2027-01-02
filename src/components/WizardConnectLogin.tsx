import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, QrCode, RefreshCw, Smartphone, Wallet } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import {
  wizardConnectNip06,
  type WizardConnectNip06State,
} from '../lib/wizardconnect/nip06';
import {
  CASHACCOUNT_RESOLVER_URL_KEY,
  clearCashAccountResolverUrl,
  getCashAccountResolverUrl,
  setCashAccountResolverUrl,
} from '../lib/cashaccount';
import { qrDataUrl } from '../lib/qr';

interface Props {
  onLogin: (pubkey: string) => Promise<void> | void;
}

export default function WizardConnectLogin({ onLogin }: Props) {
  const [state, setState] = useState<WizardConnectNip06State>(() => wizardConnectNip06.getState());
  const [copied, setCopied] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [resolverInput, setResolverInput] = useState(() => {
    try {
      return typeof localStorage !== 'undefined'
        ? localStorage.getItem(CASHACCOUNT_RESOLVER_URL_KEY) ?? ''
        : '';
    } catch {
      return '';
    }
  });
  const [resolverMessage, setResolverMessage] = useState<string | null>(null);
  const submittedRef = useRef(false);
  const statusRef = useRef(state.status);

  useEffect(() => wizardConnectNip06.subscribe(setState), []);

  const effectiveResolver = (() => {
    try {
      return getCashAccountResolverUrl(typeof localStorage !== 'undefined' ? localStorage : undefined);
    } catch {
      return null;
    }
  })();

  const saveResolver = () => {
    if (!resolverInput.trim()) {
      if (typeof localStorage !== 'undefined') clearCashAccountResolverUrl(localStorage);
      const fallback = (() => {
        try {
          return getCashAccountResolverUrl(typeof localStorage !== 'undefined' ? localStorage : undefined);
        } catch {
          return null;
        }
      })();
      setResolverInput('');
      setResolverMessage(fallback ? `Override cleared. Using build resolver ${fallback}.` : 'Resolver override cleared.');
      return;
    }
    if (typeof localStorage === 'undefined') return;
    const saved = setCashAccountResolverUrl(localStorage, resolverInput);
    if (!saved) {
      setResolverMessage('Enter an HTTPS resolver URL, or loopback HTTP for local development.');
      return;
    }
    setResolverInput(saved);
    setResolverMessage(`CashAccount resolver saved: ${saved}`);
  };

  useEffect(() => {
    statusRef.current = state.status;
  }, [state.status]);

  useEffect(() => {
    if (state.status !== 'connected' || !state.pubkey || submittedRef.current) return;
    submittedRef.current = true;
    setSubmitError(null);
    Promise.resolve(onLogin(state.pubkey)).catch((error: unknown) => {
      submittedRef.current = false;
      setSubmitError(error instanceof Error ? error.message : 'Could not finish sign-in.');
    });
  }, [state.status, state.pubkey, onLogin]);

  useEffect(() => () => {
    if (statusRef.current === 'pairing' || statusRef.current === 'connecting' || statusRef.current === 'verifying') {
      void wizardConnectNip06.cancelPairing();
    }
  }, []);

  const startPairing = () => {
    submittedRef.current = false;
    setSubmitError(null);
    setCopied(false);
    void wizardConnectNip06.pair();
  };

  const copyUri = () => {
    if (!state.uri) return;
    navigator.clipboard.writeText(state.uri).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };

  const busy = state.status === 'pairing' || state.status === 'connecting' || state.status === 'reconnecting' || state.status === 'verifying';
  const npub = state.pubkey ? nip19.npubEncode(state.pubkey) : null;
  const identityLabel = state.identitySource === 'dedicated'
    ? 'dedicated wallet key'
    : state.identitySource === 'nip06'
      ? state.accountIndex !== null && state.accountIndex !== 0
        ? `NIP-06 identity (account ${state.accountIndex})`
        : 'NIP-06 identity'
      : state.identitySource === 'cashaccount'
        ? state.cashAccount?.identifier
          ? `${state.cashAccount.identifier} (CashAccount-bound identity)`
          : 'CashAccount-bound identity'
        : 'wallet identity';

  return (
    <div className="space-y-4">
      <div className="text-center space-y-2">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-primary/10 flex items-center justify-center">
          <Wallet className="w-8 h-8 text-primary" />
        </div>
        <p className="text-sm font-bold">Sign in with your BCH wallet</p>
        <p className="text-xs text-muted-foreground">
          Connect through WizardConnect and your wallet signs with a dedicated wallet key, a NIP-06 key derived from its seed, or a CashAccount-bound key. The private key stays inside the wallet.
        </p>
      </div>

      <div className="rounded-xl bg-muted/50 p-3 space-y-1 text-[11px] text-muted-foreground">
        <p>Your wallet must advertise <code className="bg-muted px-1 rounded">nostr_wallet_key</code>, <code className="bg-muted px-1 rounded">nostr_nip06</code> or <code className="bg-muted px-1 rounded">nostr_cashaccount</code> and send <code className="bg-muted px-1 rounded">paths: []</code>. A session with xpub paths is rejected.</p>
        <p>No nsec or xpub is stored in the browser. The pairing credentials stay local and the relay only carries encrypted messages.</p>
        <p>A <code className="bg-muted px-1 rounded">nostr_nip06</code> identity is tied to the wallet seed. A <code className="bg-muted px-1 rounded">nostr_cashaccount</code> identity is derived from the wallet seed and the CashAccount category, publicly committed in the CashAccount Identity NFT, and linked to that CashAccount by design. Both are recoverable seed-derived modes; a dedicated wallet key, a nsec key or a bunker signer is the recommended choice when you want your Nostr identity separate from your BCH wallet.</p>
        <p>A CashAccount-bound sign-in checks the current binding with a trusted CashAccounts v2 resolver. A confirmed same-owner key rotation copies eligible local BCHNostr data to the new key; a transfer copies nothing.</p>
        <p>Your public profile BCH address and bChat cashaddr tags link on-chain activity to this identity. Avoid reusing an address from the same wallet seed if you want them unlinked.</p>
      </div>

      <details className="rounded-xl border border-border p-3 text-xs">
        <summary className="cursor-pointer font-medium">CashAccount resolver</summary>
        <div className="mt-2 space-y-2">
          <p className="text-[11px] text-muted-foreground">
            Needed only for <code className="bg-muted px-1 rounded">nostr_cashaccount</code>. {effectiveResolver ? <>Current: <code className="break-all">{effectiveResolver}</code></> : 'No resolver configured yet.'}
          </p>
          <input
            type="url"
            value={resolverInput}
            onChange={(event) => setResolverInput(event.target.value)}
            placeholder="https://resolver.example"
            aria-label="CashAccount resolver URL"
            className="w-full bg-muted rounded-lg px-3 py-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-primary"
          />
          <button
            type="button"
            onClick={saveResolver}
            className="w-full py-2 rounded-lg border border-border text-xs font-medium hover:bg-muted"
          >
            Save resolver
          </button>
          {resolverMessage && <p className="text-[11px] text-muted-foreground break-all">{resolverMessage}</p>}
        </div>
      </details>

      {(state.status === 'idle' || state.status === 'disconnected') && (
        <button
          onClick={startPairing}
          className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-bold text-sm hover:bg-primary/90 flex items-center justify-center gap-2"
        >
          <QrCode className="w-4 h-4" /> Connect BCH Wallet
        </button>
      )}

      {busy && state.status === 'pairing' && state.qrUri && (
        <div className="space-y-3 text-center">
          <p className="text-xs font-medium">Scan with your BCH wallet</p>
          <div className="p-3 bg-white rounded-2xl border shadow-sm inline-block">
            <img
              src={qrDataUrl(state.qrUri, { ecc: 'M', cellSize: 4, margin: 4 })}
              alt="WizardConnect QR"
              width={200}
              height={200}
              className="rounded-lg"
            />
          </div>
          <div className="flex items-center gap-1 bg-muted rounded-lg p-2">
            <code className="flex-1 text-[9px] font-mono text-muted-foreground truncate text-left">{state.uri}</code>
            <button onClick={copyUri} className="shrink-0 p-1 rounded hover:bg-background" aria-label="Copy connection URI">
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5 text-muted-foreground" />}
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground">Waiting for your wallet to approve the connection...</p>
          <button onClick={() => { void wizardConnectNip06.cancelPairing(); }} className="text-xs text-muted-foreground hover:text-foreground">
            Cancel
          </button>
        </div>
      )}

      {(state.status === 'connecting' || state.status === 'reconnecting') && (
        <div className="flex flex-col items-center gap-2 py-2 text-center">
          <Smartphone className="w-8 h-8 text-primary/40" />
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <div className="w-3.5 h-3.5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
            Reconnecting to your BCH wallet...
          </div>
          {npub && <p className="text-[10px] font-mono break-all text-muted-foreground/80">{npub}</p>}
        </div>
      )}

      {state.status === 'verifying' && state.pubkey && (
        <div className="flex flex-col items-center gap-2 py-2 text-center">
          <Smartphone className="w-8 h-8 text-primary/40" />
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <div className="w-3.5 h-3.5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
            Verifying CashAccount binding...
          </div>
          {npub && <p className="text-[10px] font-mono break-all text-muted-foreground/80">{npub}</p>}
        </div>
      )}

      {state.status === 'connected' && state.pubkey && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/20 p-3 space-y-1 text-center">
          <p className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">Wallet connected</p>
          <p className="text-[11px] text-muted-foreground break-all font-mono">{npub}</p>
          {state.cashAccount && (
            <p className="text-[11px] text-muted-foreground">
              {state.cashAccount.identifier || state.cashAccount.category}
              {' · '}{state.cashAccount.network} · rotation {state.cashAccount.rotation}
            </p>
          )}
          <p className="text-[11px] text-muted-foreground">Signing in with your {identityLabel}...</p>
        </div>
      )}

      {(state.status === 'error' || submitError) && (
        <div className="space-y-3">
          <div className="rounded-xl bg-red-500/10 border border-red-500/20 p-3">
            <p className="text-xs text-red-500 break-all">{submitError || state.error || 'WizardConnect failed.'}</p>
          </div>
          <button
            onClick={startPairing}
            className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-medium flex items-center justify-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Try Again
          </button>
        </div>
      )}
    </div>
  );
}
