import { useEffect, useMemo, useState } from 'react';
import type { Filter } from 'nostr-tools';
import { countEventsOnRelays, type RelayCountResult } from '../lib/nip45Client';
import { getReadRelays } from './useNostrPublish';

export interface UseNostrCountOptions {
  filters: Filter[];
  enabled?: boolean;
  relays?: string[];
  timeoutMs?: number;
}

interface CountState {
  key: string;
  count: number;
  approximate: boolean;
  results: RelayCountResult[];
}

export function useNostrCount({ filters, enabled = true, relays, timeoutMs }: UseNostrCountOptions) {
  const filtersJson = useMemo(() => JSON.stringify(filters), [filters]);
  const relaysKey = relays?.join(',') ?? '';
  const [state, setState] = useState<CountState>({
    key: '',
    count: 0,
    approximate: false,
    results: [],
  });

  useEffect(() => {
    if (!enabled || filters.length === 0) return;
    const controller = new AbortController();
    const targetRelays = relays && relays.length > 0 ? relays : getReadRelays().slice(0, 3);
    countEventsOnRelays(filters, targetRelays, {
      timeoutMs,
      signal: controller.signal,
    }).then((aggregated) => {
      if (controller.signal.aborted) return;
      setState({
        key: filtersJson,
        count: aggregated.count,
        approximate: aggregated.approximate,
        results: aggregated.results,
      });
    }).catch(() => {
      if (controller.signal.aborted) return;
      setState({ key: filtersJson, count: 0, approximate: true, results: [] });
    });
    return () => controller.abort();
    // filtersJson captures the filter contents; filters itself is rebuilt by callers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtersJson, enabled, timeoutMs, relaysKey]);

  const loading = enabled && filters.length > 0 && state.key !== filtersJson;
  return {
    count: state.count,
    approximate: state.approximate,
    loading,
    results: state.results,
  };
}
