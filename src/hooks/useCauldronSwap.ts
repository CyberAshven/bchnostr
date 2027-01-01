import { useState, useCallback } from 'react';
import { useTipWallet } from './useTipWallet';
import {
  executeBuy, executeSell, SlippageExceededError,
  type SwapExecuteResult, type SellExecuteResult,
} from '../lib/cauldronExecute';

export type SwapPhase = 'idle' | 'executing' | 'done' | 'error';

export interface UseCauldronSwap {
  phase: SwapPhase;
  txid: string | null;
  error: string | null;
  /** Can an in-app BUY be attempted? (wallet exists + unlocked + has BCH) */
  canSwap: boolean;
  walletReady: boolean;
  walletLocked: boolean;
  balanceSats: bigint;
  /** Token balance (base units) the wallet holds for a given category. */
  tokenBalanceBase: (category: string) => bigint;
  /** Execute a BUY (BCH→token). ONLY from an explicit user confirmation. */
  swap: (tokenId: string, demandWhole: number, decimals: number, slippage: number) => Promise<void>;
  /** Execute a SELL (token→BCH). ONLY from an explicit user confirmation. */
  sell: (tokenId: string, supplyWhole: number, decimals: number, slippage: number) => Promise<void>;
  reset: () => void;
}

/**
 * Orchestrates in-app Cauldron buys AND sells using the existing BCH Nostr
 * wallet. Pulls the WIF in-memory at execution time and hands it to the
 * execute module (local signing). Never signs/broadcasts except when swap()
 * or sell() is invoked by a user action; every safety gate lives in
 * lib/cauldronExecute.ts (route → build → min-output → verify → broadcast).
 */
export function useCauldronSwap(): UseCauldronSwap {
  const wallet = useTipWallet();
  const [phase, setPhase] = useState<SwapPhase>('idle');
  const [txid, setTxid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const walletReady = !!wallet.ready && !wallet.locked;
  const walletLocked = !!wallet.locked;
  const canSwap = wallet.hasWallet && !wallet.locked && wallet.balanceSats > BigInt(0);

  const tokenBalanceBase = useCallback(
    (category: string) => wallet.tokenBalances[category?.toLowerCase()] ?? BigInt(0),
    [wallet.tokenBalances],
  );

  const refreshAfter = () => setTimeout(() => {
    wallet.refreshBalance?.().catch(() => {});
    wallet.refreshTokenBalances?.().catch(() => {});
  }, 4000);

  const handleError = (e: unknown) => {
    setPhase('error');
    if (e instanceof SlippageExceededError) {
      setError('Price moved beyond your slippage tolerance — cancelled. Try again or raise slippage.');
    } else {
      setError(e instanceof Error ? e.message : 'Transaction failed');
    }
  };

  const swap = useCallback(async (
    tokenId: string, demandWhole: number, decimals: number, slippage: number,
  ) => {
    setError(null); setTxid(null);
    const wif = wallet.getWIF();
    if (!wif) { setPhase('error'); setError(wallet.locked ? 'Unlock your wallet to swap.' : 'No wallet available.'); return; }
    setPhase('executing');
    try {
      const res: SwapExecuteResult = await executeBuy({ tokenId, demandWhole, decimals, wif, slippage });
      setTxid(res.txid); setPhase('done'); refreshAfter();
    } catch (e) { handleError(e); }
  }, [wallet]);

  const sell = useCallback(async (
    tokenId: string, supplyWhole: number, decimals: number, slippage: number,
  ) => {
    setError(null); setTxid(null);
    const wif = wallet.getWIF();
    if (!wif) { setPhase('error'); setError(wallet.locked ? 'Unlock your wallet to sell.' : 'No wallet available.'); return; }
    setPhase('executing');
    try {
      const res: SellExecuteResult = await executeSell({ tokenId, supplyWhole, decimals, wif, slippage });
      setTxid(res.txid); setPhase('done'); refreshAfter();
    } catch (e) { handleError(e); }
  }, [wallet]);

  const reset = useCallback(() => { setPhase('idle'); setTxid(null); setError(null); }, []);

  return {
    phase, txid, error, canSwap, walletReady, walletLocked,
    balanceSats: wallet.balanceSats,
    tokenBalanceBase,
    swap, sell, reset,
  };
}
