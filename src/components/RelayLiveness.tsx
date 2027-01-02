import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle, Info, Loader2 } from 'lucide-react';
import { verifyEvent, type Event } from 'nostr-tools';
import { useNostrQuery } from '../hooks/useNostrQuery';
import {
  RELAY_MONITOR_KIND,
  buildRelayDiscoveryFilter,
  normalizeMonitorRelayUrl,
  parseMonitorAnnouncement,
  parseRelayDiscoveryEvent,
  summarizeLivenessBatch,
  type RelayDiscovery,
  type RelayMonitorAnnouncement,
} from '../lib/nip66';

function shortKey(pubkey: string): string {
  return pubkey.length > 16 ? `${pubkey.slice(0, 10)}...${pubkey.slice(-6)}` : pubkey;
}

function currentTimeMs(): number {
  return Date.now();
}

function verified(event: Event): boolean {
  try {
    return verifyEvent(event);
  } catch {
    return false;
  }
}

function formatAge(ageSeconds: number): string {
  if (ageSeconds < 60) return `${ageSeconds}s ago`;
  if (ageSeconds < 3600) return `${Math.floor(ageSeconds / 60)}m ago`;
  if (ageSeconds < 86400) return `${Math.floor(ageSeconds / 3600)}h ago`;
  return `${Math.floor(ageSeconds / 86400)}d ago`;
}

function rttSummary(rtt: RelayDiscovery['rtt']): string {
  const parts: string[] = [];
  if (rtt.open !== undefined) parts.push(`open ${rtt.open} ms`);
  if (rtt.read !== undefined) parts.push(`read ${rtt.read} ms`);
  if (rtt.write !== undefined) parts.push(`write ${rtt.write} ms`);
  return parts.length ? parts.join(', ') : 'no RTT reported';
}

export default function RelayLiveness({ relayUrl }: { relayUrl: string }) {
  const [nowMs, setNowMs] = useState(() => currentTimeMs());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(currentTimeMs()), 60000);
    return () => clearInterval(timer);
  }, []);

  const normalized = useMemo(() => normalizeMonitorRelayUrl(relayUrl), [relayUrl]);
  const discoveryFilter = useMemo(
    () => (normalized ? buildRelayDiscoveryFilter(normalized) : null),
    [normalized],
  );

  const { events: discoveryEvents, loading: discoveryLoading } = useNostrQuery({
    filters: discoveryFilter ? [discoveryFilter] : [],
    enabled: Boolean(discoveryFilter),
  });

  const discoveries = useMemo(() => {
    if (!normalized) return [];
    const parsed: RelayDiscovery[] = [];
    for (const event of discoveryEvents) {
      if (!verified(event)) continue;
      const discovery = parseRelayDiscoveryEvent(event);
      if (discovery && discovery.relayUrl === normalized) parsed.push(discovery);
    }
    return parsed;
  }, [discoveryEvents, normalized]);

  const monitorPubkeys = useMemo(() => {
    const keys = new Set<string>();
    for (const discovery of discoveries) {
      if (discovery.monitorPubkey) keys.add(discovery.monitorPubkey);
    }
    return [...keys].slice(0, 50);
  }, [discoveries]);

  const { events: announcementEvents, loading: announcementLoading } = useNostrQuery({
    filters: monitorPubkeys.length > 0
      ? [{ kinds: [RELAY_MONITOR_KIND], authors: monitorPubkeys, limit: Math.min(200, monitorPubkeys.length * 2 + 10) }]
      : [],
    enabled: monitorPubkeys.length > 0,
  });

  const announcements = useMemo(() => {
    const parsed: RelayMonitorAnnouncement[] = [];
    for (const event of announcementEvents) {
      if (!verified(event)) continue;
      const announcement = parseMonitorAnnouncement(event);
      if (announcement) parsed.push(announcement);
    }
    return parsed;
  }, [announcementEvents]);

  const livenessBatch = useMemo(() => {
    if (!normalized) return null;
    return summarizeLivenessBatch({
      relayUrls: [normalized],
      discoveries,
      announcements,
      nowMs,
      minRelays: 1,
      maxDownRatio: 1,
    });
  }, [normalized, discoveries, announcements, nowMs]);
  const summary = livenessBatch?.summaries[0] ?? null;
  const suppressedDown = Boolean(livenessBatch?.suppressed || summary?.reachable === false) && summary?.status === 'consensus';

  if (!normalized || !discoveryFilter || !summary) {
    return (
      <div className="rounded-lg border border-border bg-muted/20 p-3 text-[11px] text-muted-foreground">
        Liveness monitoring is unavailable for this relay URL.
      </div>
    );
  }

  const loading = discoveryLoading || announcementLoading;

  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5 text-primary" /> Relay liveness (NIP-66)
        </p>
        <span className="text-[10px] font-mono text-muted-foreground truncate max-w-[55%]" title={normalized}>
          {normalized}
        </span>
      </div>

      {loading && summary.reports.length === 0 ? (
        <p className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Looking up monitor reports...
        </p>
      ) : (
        <>
          <div className={`flex items-start gap-2 rounded-lg border p-2.5 text-[11px] ${
            suppressedDown
              ? 'border-red-500/25 bg-red-500/10 text-red-800 dark:text-red-300'
              : summary.status === 'consensus'
                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                : summary.status === 'single-source'
                  ? 'border-amber-500/25 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                  : 'border-border bg-background text-muted-foreground'
          }`}>
            {suppressedDown
              ? <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              : summary.status === 'consensus'
                ? <CheckCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                : summary.status === 'single-source'
                  ? <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  : <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold">
                {suppressedDown
                  ? 'Monitors report no RTT (suppressed, not healthy consensus)'
                  : summary.status === 'consensus'
                    ? `Consensus from ${summary.freshCount} fresh monitors`
                    : summary.status === 'single-source'
                      ? 'Single source (advisory only)'
                      : 'No fresh monitor data'}
              </p>
              {summary.status === 'consensus' && !suppressedDown && summary.consensus && (
                <p className="text-[10px]">
                  Median RTT: {rttSummary(summary.consensus.rtt)}
                  {summary.consensus.nips.length > 0 ? ` | NIPs: ${summary.consensus.nips.join(', ')}` : ''}
                </p>
              )}
              {summary.warnings.map((warning) => (
                <p key={warning} className="text-[10px] opacity-90">{warning}</p>
              ))}
              <p className="text-[10px] text-muted-foreground">
                Monitoring never changes relay connectivity or the enabled relay list.
              </p>
            </div>
          </div>

          {summary.reports.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              No kind 30166 reports found for this relay. It remains connected exactly as configured.
            </p>
          ) : (
            <div className="space-y-2">
              {summary.reports.map((report) => {
                const d = report.discovery;
                return (
                  <div key={report.monitorPubkey} className="rounded-lg border border-border bg-background p-2.5 text-[10px] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-muted-foreground" title={report.monitorPubkey}>
                        {shortKey(report.monitorPubkey)}
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        <span className="text-muted-foreground">{formatAge(report.ageSeconds)}</span>
                        <span className={`px-1.5 py-0.5 rounded font-semibold ${
                          report.fresh
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}>
                          {report.fresh ? 'fresh' : 'stale'}
                        </span>
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 text-muted-foreground">
                      <p><span className="text-foreground font-medium">RTT:</span> {rttSummary(d.rtt)}</p>
                      <p><span className="text-foreground font-medium">Network:</span> {d.networks.length ? d.networks.join(', ') : '—'}</p>
                      <p><span className="text-foreground font-medium">Type:</span> {d.relayTypes.length ? d.relayTypes.join(', ') : '—'}</p>
                      <p className="break-words">
                        <span className="text-foreground font-medium">NIPs:</span>{' '}
                        {d.nips.length ? d.nips.map((nip) => `NIP-${nip}`).join(', ') : '—'}
                        {d.unsupportedNips.length > 0 ? ` (unsupported: ${d.unsupportedNips.join(', ')})` : ''}
                      </p>
                      <p className="break-words">
                        <span className="text-foreground font-medium">Requirements:</span>{' '}
                        {d.requirements.length > 0
                          ? d.requirements.map((req) => `${req.value ? '' : '!'}${req.key}`).join(', ')
                          : '—'}
                      </p>
                      <p>
                        <span className="text-foreground font-medium">Monitor freq:</span>{' '}
                        {report.announcement?.frequency ? `${report.announcement.frequency}s` : '—'}
                      </p>
                      {d.topics.length > 0 && (
                        <p className="sm:col-span-2 break-words">
                          <span className="text-foreground font-medium">Topics:</span> {d.topics.join(', ')}
                        </p>
                      )}
                      {d.kinds.length > 0 && (
                        <p className="sm:col-span-2 break-words">
                          <span className="text-foreground font-medium">Kinds:</span>{' '}
                          {d.kinds.map((item) => `${item.accepted ? '' : '!'}${item.kind}`).join(', ')}
                        </p>
                      )}
                      {d.nip11 && (
                        <p className="sm:col-span-2 break-words">
                          <span className="text-foreground font-medium">NIP-11:</span>{' '}
                          {d.nip11.name || 'unnamed'}{d.nip11.version ? ` v${d.nip11.version}` : ''}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
