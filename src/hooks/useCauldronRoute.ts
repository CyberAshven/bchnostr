import { useState, useEffect } from 'react';
import { quoteBuyForUsd, type CauldronRouteQuote } from '../lib/cauldronRoute';

// Reactive, read-only Cauldron buy-quote for a USD amount. Loads the CashLab
// router lazily on first use. NEVER signs or touches the wallet — it only
// computes what a swap would cost/yield. Execution is Phase 2/3.
export function useCauldronRoute(
  tokenId: string | undefined,
  usd: number,
  bchPriceUsd: number | null,
  decimals: number,
): { quote: CauldronRouteQuote | null; loading: boolean; error: boolean } {
  const [quote, setQuote] = useState<CauldronRouteQuote | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!tokenId || !bchPriceUsd || usd <= 0) {
      setQuote(null);
      setLoading(false);
      setError(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(false);
    quoteBuyForUsd(tokenId, usd, bchPriceUsd, decimals)
      .then(q => { if (alive) { setQuote(q); setLoading(false); } })
      .catch(() => { if (alive) { setQuote(null); setLoading(false); setError(true); } });
    return () => { alive = false; };
  }, [tokenId, usd, bchPriceUsd, decimals]);

  return { quote, loading, error };
}
