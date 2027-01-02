import React, { useEffect, useState } from 'react';
import { Check, RefreshCw, Smartphone, Unplug } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import {
  clearCashAccountMigrationNotice,
  readCashAccountMigrationNotice,
  type CashAccountMigrationNotice,
} from '../lib/cashaccount';
import {
  wizardConnectNip06,
  type WizardConnectNip06State,
} from '../lib/wizardconnect/nip06';

/**
 * WizardConnect status panel — displayed inside Settings > Wallet.
 * Pairing happens on the login screen before any Nostr account step, so the
 * BCH wallet creates the NIP-06 identity instead of adding a wallet after
 * registration.
 */
export function WizardConnectPanel() {
  const { user, logout } = useAppContext();
  const [state, setState] = useState<WizardConnectNip06State>(() => wizardConnectNip06.getState());
  const [migrationNotice, setMigrationNotice] = useState<CashAccountMigrationNotice | null>(() => {
    try {
      return typeof localStorage !== 'undefined' ? readCashAccountMigrationNotice(localStorage) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => wizardConnectNip06.subscribe(setState), []);

  const npub = state.pubkey ? nip19.npubEncode(state.pubkey) : null;
  const connected = state.status === 'connected' || state.status === 'connecting' || state.status === 'reconnecting' || state.status === 'verifying';
  const needsReconnect = user?.loginMethod === 'wizardconnect' && !connected;
  const identityLabel = state.identitySource === 'dedicated'
    ? 'Dedicated wallet key (not derived from the BCH seed)'
    : state.identitySource === 'nip06'
      ? state.accountIndex !== null && state.accountIndex !== 0
        ? `NIP-06 identity (account ${state.accountIndex})`
        : 'NIP-06 identity (wallet seed account 0)'
      : state.identitySource === 'cashaccount'
        ? 'CashAccount-bound Nostr identity (publicly linked, recoverable)'
        : 'Nostr identity';

  const dismissMigrationNotice = () => {
    try { clearCashAccountMigrationNotice(localStorage); } catch { /* ignore */ }
    setMigrationNotice(null);
  };

  const handleDisconnect = async () => {
    if (user?.loginMethod === 'wizardconnect') {
      await logout();
    } else {
      await wizardConnectNip06.disconnect();
    }
  };

  return (
    <div className="glass-card">
      <h3 className="font-semibold text-sm flex items-center gap-2 mb-3">
        <Smartphone className="w-4 h-4 text-primary" /> WizardConnect
      </h3>

      {migrationNotice && (
        <div className="rounded-lg bg-sky-500/10 border border-sky-500/20 p-3 mb-3 space-y-1 text-[11px]">
          <p className="font-medium text-sky-700 dark:text-sky-300">
            CashAccount rotation migrated {migrationNotice.copiedKeys} local item{migrationNotice.copiedKeys === 1 ? '' : 's'} to the new Nostr key.
          </p>
          <p className="text-muted-foreground break-all font-mono">
            {nip19.npubEncode(migrationNotice.fromPubkey)} to {nip19.npubEncode(migrationNotice.toPubkey)}
          </p>
          <p className="text-muted-foreground">
            Profile and follow-list caches moved locally. Save your profile or update a follow to publish them from the new npub.
          </p>
          <button onClick={dismissMigrationNotice} className="text-muted-foreground hover:text-foreground underline">
            Dismiss
          </button>
        </div>
      )}

      {connected && state.pubkey ? (
        <div className="space-y-3">
          <div className="flex items-center gap-3 p-3 rounded-lg bg-emerald-500/5 border border-emerald-500/20">
            <div className="w-10 h-10 rounded-full bg-emerald-500/10 flex items-center justify-center shrink-0">
              <Check className="w-5 h-5 text-emerald-500" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-emerald-600">
                {state.status === 'connected' ? 'Connected' : state.status === 'verifying' ? 'Verifying' : 'Reconnecting'}
              </p>
              <p className="text-xs text-muted-foreground truncate">{state.walletName || 'BCH Wallet'}</p>
            </div>
          </div>
          {npub && (
            <div className="bg-muted rounded-lg p-2.5">
              <p className="text-[10px] text-muted-foreground mb-1">{identityLabel}</p>
              <code className="text-[10px] font-mono break-all">{npub}</code>
            </div>
          )}
          {state.cashAccount && (
            <div className="bg-muted rounded-lg p-2.5 space-y-1">
              <p className="text-[10px] font-medium">
                {state.cashAccount.identifier || 'CashAccount'} ({state.cashAccount.network})
              </p>
              <p className="text-[10px] text-muted-foreground break-all font-mono">
                category {state.cashAccount.category} · rotation {state.cashAccount.rotation}
              </p>
              {state.cashAccount.retiredBindings.length > 0 && (
                <p className="text-[10px] text-muted-foreground break-all font-mono">
                  Retired npubs: {state.cashAccount.retiredBindings.map((binding) => nip19.npubEncode(binding.pubkey)).join(', ')}
                </p>
              )}
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            Signing happens inside your BCH wallet. The private key never enters this browser. Sessions that send xpub paths are rejected, and no xpub is stored.
          </p>
          {state.identitySource === 'nip06' && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              NIP-06 is a convenience login tied to your BCH wallet seed. For a separate identity, use a dedicated wallet key, a nsec key or a bunker signer, and avoid publishing an address from the same wallet seed.
            </p>
          )}
          {state.identitySource === 'cashaccount' && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              CashAccount-bound key: the npub is derived from your wallet seed and the CashAccount category and is publicly committed in the Identity NFT, so it is linked to that CashAccount by design. Same-owner rotation copies eligible local data to the new npub; a transfer copies nothing, and old posts and DMs stay with the old key.
            </p>
          )}
          {state.identitySource === 'dedicated' && (
            <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
              Dedicated wallet key: signing stays in the wallet without a NIP-06 seed derivation. Keep the profile BCH address separate from this identity if you want unlinkable activity.
            </p>
          )}
          {state.error && (
            <p className="text-[11px] text-amber-500 break-all">{state.error}</p>
          )}
          <button
            onClick={() => { void handleDisconnect(); }}
            className="flex items-center justify-center gap-2 w-full py-2 rounded-lg border border-border hover:bg-muted text-sm text-muted-foreground hover:text-red-500"
          >
            <Unplug className="w-4 h-4" /> Disconnect
          </button>
        </div>
      ) : needsReconnect ? (
        <div className="space-y-3">
          <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 p-3">
            <p className="text-xs font-medium">BCH wallet not connected</p>
            <p className="text-[11px] text-muted-foreground mt-1">
              Reconnect the wallet to sign events and encrypted messages again.
            </p>
          </div>
          {state.error && (
            <p className="text-[11px] text-red-500 break-all">{state.error}</p>
          )}
          <div className="flex gap-2">
            <button
              onClick={() => { void wizardConnectNip06.restore(); }}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90"
            >
              <RefreshCw className="w-4 h-4" /> Reconnect
            </button>
            <button
              onClick={() => { void logout(); }}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border border-border text-sm text-muted-foreground hover:text-red-500 hover:bg-muted"
            >
              <Unplug className="w-4 h-4" /> Disconnect
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Sign in with your BCH wallet from the login screen. WizardConnect signs with a dedicated wallet key, a NIP-06 key from the wallet seed, or a CashAccount-bound key, without exporting the key. Dedicated wallet keys and separate nsec or bunker identities stay unlinked from the BCH seed; a CashAccount-bound identity is publicly linked to its CashAccount by design.
          </p>
          {state.error && (
            <p className="text-[11px] text-red-500 break-all">{state.error}</p>
          )}
        </div>
      )}
    </div>
  );
}
