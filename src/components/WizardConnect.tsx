import React, { useEffect, useState } from 'react';
import { Check, RefreshCw, Smartphone, Unplug } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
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

  useEffect(() => wizardConnectNip06.subscribe(setState), []);

  const npub = state.pubkey ? nip19.npubEncode(state.pubkey) : null;
  const connected = state.status === 'connected' || state.status === 'connecting' || state.status === 'reconnecting';
  const needsReconnect = user?.loginMethod === 'wizardconnect' && !connected;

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

      {connected && state.pubkey ? (
        <div className="space-y-3">
          <div className="flex items-center gap-3 p-3 rounded-lg bg-emerald-500/5 border border-emerald-500/20">
            <div className="w-10 h-10 rounded-full bg-emerald-500/10 flex items-center justify-center shrink-0">
              <Check className="w-5 h-5 text-emerald-500" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-emerald-600">
                {state.status === 'connected' ? 'Connected' : 'Reconnecting'}
              </p>
              <p className="text-xs text-muted-foreground truncate">{state.walletName || 'BCH Wallet'}</p>
            </div>
          </div>
          {npub && (
            <div className="bg-muted rounded-lg p-2.5">
              <p className="text-[10px] text-muted-foreground mb-1">NIP-06 Nostr identity</p>
              <code className="text-[10px] font-mono break-all">{npub}</code>
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            Signing happens inside your BCH wallet. The private key never enters this browser. Xpubs are not stored or passed on.
          </p>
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
            Sign in with your BCH wallet from the login screen. WizardConnect creates your Nostr identity from the wallet seed at the NIP-06 path, and the wallet signs events without exporting the key.
          </p>
          {state.error && (
            <p className="text-[11px] text-red-500 break-all">{state.error}</p>
          )}
        </div>
      )}
    </div>
  );
}
