import { useState, useEffect } from 'react';
import { prepareSellForSupply, type CauldronSellQuote } from '../lib/cauldronRoute';

// Reactive, read-only Cauldron SELL quote: how much BCH you'd get for selling
// `supplyWhole` tokens. Loads the CashLab router lazily. Never signs.
export function useCauldronSellRoute(
  tokenId: string | undefined,
  supplyWhole: number,
  decimals: number,
): { quote: CauldronSellQuote | null; loading: boolean; error: boolean } {
  const [quote, setQuote] = useState<CauldronSellQuote | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!tokenId || supplyWhole <= 0) {
      setQuote(null); setLoading(false); setError(false);
      return;
    }
    let alive = true;
    setLoading(true); setError(false);
    prepareSellForSupply(tokenId, supplyWhole, decimals)
      .then(r => { if (alive) { setQuote(r?.quote ?? null); setLoading(false); } })
      .catch(() => { if (alive) { setQuote(null); setLoading(false); setError(true); } });
    return () => { alive = false; };
  }, [tokenId, supplyWhole, decimals]);

  return { quote, loading, error };
}
