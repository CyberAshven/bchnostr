import { describe, expect, it } from 'vitest';
import {
  RELAY_DISCOVERY_KIND,
  RELAY_MONITOR_KIND,
  applyMassDownGuard,
  buildRelayDiscoveryFilter,
  isDiscoveryFresh,
  parseMonitorAnnouncement,
  parseRelayDiscoveryEvent,
  summarizeLivenessBatch,
  summarizeRelayLiveness,
  type RelayDiscovery,
} from './nip66';

const RELAY = 'wss://relay.example.com/';
const MONITOR_A = 'a'.repeat(64);
const MONITOR_B = 'b'.repeat(64);

function discoveryEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: '1'.repeat(64),
    kind: RELAY_DISCOVERY_KIND,
    pubkey: MONITOR_A,
    created_at: 1_700_000_000,
    content: '',
    tags: [
      ['d', 'wss://relay.example.com'],
      ['n', 'clearnet'],
      ['T', 'General'],
      ['N', '40'],
      ['N', '33'],
      ['R', '!payment'],
      ['R', 'auth'],
      ['t', 'nostr'],
      ['k', '1'],
      ['k', '!30023'],
      ['rtt-open', '234'],
      ['g', 'ww8p1r4t8'],
    ],
    ...overrides,
  };
}

function monitorEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: '2'.repeat(64),
    kind: RELAY_MONITOR_KIND,
    pubkey: MONITOR_A,
    created_at: 1_700_000_000,
    content: '',
    tags: [
      ['frequency', '3600'],
      ['timeout', 'open', '5000'],
      ['timeout', '3000', 'read'],
      ['timeout', '2000'],
      ['c', 'open'],
      ['c', 'nip11'],
      ['g', 'ww8p1r4t8'],
    ],
    ...overrides,
  };
}

describe('NIP-66 relay URL normalization and discovery parser', () => {
  it('normalizes d relay URLs and rejects blocked/insecure values', () => {
    const parsed = parseRelayDiscoveryEvent(discoveryEvent());
    expect(parsed).toMatchObject({
      kind: RELAY_DISCOVERY_KIND,
      relayUrl: RELAY,
      d: RELAY,
      monitorPubkey: MONITOR_A,
      rtt: { open: 234 },
      networks: ['clearnet'],
      relayTypes: ['General'],
      nips: ['40', '33'],
      requirements: [
        { key: 'payment', value: false },
        { key: 'auth', value: true },
      ],
      topics: ['nostr'],
      kinds: [
        { kind: 1, accepted: true },
        { kind: 30023, accepted: false },
      ],
      geohashes: ['ww8p1r4t8'],
    });
    expect(parseRelayDiscoveryEvent(discoveryEvent({ tags: [['d', 'WSS://Relay.Example.com:443']] }))?.d).toBe(RELAY);
    expect(parseRelayDiscoveryEvent(discoveryEvent({ tags: [['d', 'wss://relay.bchnostr.com']] }))).toBeNull();
    expect(parseRelayDiscoveryEvent(discoveryEvent({ tags: [['d', 'ws://relay.example.com']] }))?.relayUrl).toBe('ws://relay.example.com/');
    const pubkeyHash = 'c'.repeat(64);
    expect(parseRelayDiscoveryEvent(discoveryEvent({ tags: [['d', pubkeyHash]] }))).toMatchObject({
      relayUrl: null,
      identifierPubkey: pubkeyHash,
      d: pubkeyHash,
    });
  });

  it('parses repeated N/R/t/k tags with negation and validates RTT', () => {
    const parsed = parseRelayDiscoveryEvent(discoveryEvent({
      tags: [
        ['d', 'wss://relay.example.com'],
        ['N', '40'], ['N', '!29'], ['N', '33'],
        ['R', 'auth'], ['R', 'auth'], ['R', '!payment'], ['R', 'pow'],
        ['t', 'cats'], ['t', 'dogs'],
        ['k', '1'], ['k', '!1'], ['k', '!30023'],
        ['rtt-open', '100'], ['rtt-read', '250.5'], ['rtt-write', '0'],
      ],
    }));
    expect(parsed?.nips).toEqual(['40', '33']);
    expect(parsed?.unsupportedNips).toEqual(['29']);
    expect(parsed?.requirements).toEqual([
      { key: 'auth', value: true },
      { key: 'payment', value: false },
      { key: 'pow', value: true },
    ]);
    expect(parsed?.topics).toEqual(['cats', 'dogs']);
    expect(parsed?.kinds).toEqual([
      { kind: 1, accepted: true },
      { kind: 1, accepted: false },
      { kind: 30023, accepted: false },
    ]);
    expect(parsed?.rtt).toEqual({ open: 100, read: 250.5, write: 0 });

    for (const bad of ['-1', 'abc', 'NaN', '600001', '']) {
      expect(parseRelayDiscoveryEvent(discoveryEvent({
        tags: [['d', 'wss://relay.example.com'], ['rtt-open', bad]],
      }))).toBeNull();
    }
    expect(parseRelayDiscoveryEvent(discoveryEvent({
      tags: [['d', 'wss://relay.example.com'], ['k', '!abc']],
    }))).toBeNull();
    expect(parseRelayDiscoveryEvent(discoveryEvent({
      tags: [['d', 'wss://relay.example.com'], ['R', 'bad key']],
    }))).toBeNull();
    expect(parseRelayDiscoveryEvent(discoveryEvent({
      tags: [['d', 'wss://relay.example.com'], ['R', 'auth'], ['R', '!auth']],
    }))).toBeNull();
  });

  it('parses optional NIP-11 content and ignores malformed optional content', () => {
    const withNip11 = parseRelayDiscoveryEvent(discoveryEvent({
      content: JSON.stringify({ name: 'Example Relay', supported_nips: [1, 11, 'bad'], limitation: { auth_required: true } }),
    }));
    expect(withNip11?.nip11).toMatchObject({
      name: 'Example Relay',
      supported_nips: [1, 11],
      limitation: { auth_required: true },
    });
    expect(parseRelayDiscoveryEvent(discoveryEvent({ content: '{broken' }))?.nip11).toBeUndefined();
    expect(parseRelayDiscoveryEvent(discoveryEvent({ content: '[]' }))?.nip11).toBeUndefined();
    expect(parseRelayDiscoveryEvent(discoveryEvent({ content: 'x'.repeat(70000) }))).toBeNull();
    expect(parseRelayDiscoveryEvent(discoveryEvent({ kind: 10166 }))).toBeNull();
  });
});

describe('NIP-66 monitor announcements', () => {
  it('parses frequency, timeout forms, checks and geohashes', () => {
    const parsed = parseMonitorAnnouncement(monitorEvent());
    expect(parsed).toMatchObject({
      kind: RELAY_MONITOR_KIND,
      frequency: 3600,
      timeouts: [
        { test: 'open', timeoutMs: 5000 },
        { test: 'read', timeoutMs: 3000 },
        { timeoutMs: 2000 },
      ],
      checks: ['open', 'nip11'],
      geohashes: ['ww8p1r4t8'],
      pubkey: MONITOR_A,
    });
    expect(parseMonitorAnnouncement(monitorEvent({ tags: [['frequency', '0']] }))).toBeNull();
    expect(parseMonitorAnnouncement(monitorEvent({ tags: [['frequency', '3600'], ['timeout', 'open', 'nope']] }))).toBeNull();
    expect(parseMonitorAnnouncement(monitorEvent({ tags: [['frequency', '3600'], ['c', 'BAD']] }))).toBeNull();
    expect(parseMonitorAnnouncement(monitorEvent({ tags: [['frequency', '3600'], ['timeout', 'open', '999999']] }))).toBeNull();
  });

  it('treats frequencies as per-monitor freshness windows', () => {
    const discovery = parseRelayDiscoveryEvent(discoveryEvent({ created_at: 1_000_000 }))!;
    const announcement = parseMonitorAnnouncement(monitorEvent({ tags: [['frequency', '3600']] }))!;
    const now = 1_000_000 * 1000;
    expect(isDiscoveryFresh(discovery, announcement, now + 3 * 3600 * 1000)).toBe(true);
    expect(isDiscoveryFresh(discovery, announcement, now + 3 * 3600 * 1000 + 1000)).toBe(false);
    expect(isDiscoveryFresh(discovery, undefined, now + 23 * 3600 * 1000)).toBe(true);
    expect(isDiscoveryFresh(discovery, undefined, now + 25 * 3600 * 1000)).toBe(false);
    expect(isDiscoveryFresh(discovery, undefined, now - 6 * 60 * 1000)).toBe(false);
    const fast = parseMonitorAnnouncement(monitorEvent({ tags: [['frequency', '60']] }))!;
    expect(isDiscoveryFresh(discovery, fast, now + 4 * 60 * 1000)).toBe(true);
    expect(isDiscoveryFresh(discovery, fast, now + 6 * 60 * 1000)).toBe(false);
  });
});

describe('NIP-66 consensus, single-source and mass-down guards', () => {
  const now = 1_700_000_000 * 1000 + 60_000;
  const reportA = parseRelayDiscoveryEvent(discoveryEvent({
    pubkey: MONITOR_A,
    created_at: 1_700_000_000,
    tags: [
      ['d', 'wss://relay.example.com'],
      ['rtt-open', '100'],
      ['N', '1'],
      ['R', 'auth'],
      ['n', 'clearnet'],
      ['T', 'General'],
    ],
  }))!;
  const reportB = parseRelayDiscoveryEvent(discoveryEvent({
    id: '3'.repeat(64),
    pubkey: MONITOR_B,
    created_at: 1_700_000_000,
    tags: [
      ['d', 'wss://relay.example.com'],
      ['rtt-open', '300'],
      ['N', '1'],
      ['N', '40'],
      ['R', 'auth'],
      ['R', '!payment'],
      ['n', 'clearnet'],
      ['T', 'PrivateInbox'],
    ],
  }))!;

  it('requires multiple fresh monitors for consensus and keeps single sources advisory', () => {
    const single = summarizeRelayLiveness({ relayUrl: RELAY, discoveries: [reportA], nowMs: now });
    expect(single).toMatchObject({ status: 'single-source', singleSource: true, consensus: null, freshCount: 1, reachable: null });
    expect(single.warnings.join(' ')).toMatch(/single/i);

    const consensus = summarizeRelayLiveness({ relayUrl: RELAY, discoveries: [reportA, reportB], nowMs: now });
    expect(consensus).toMatchObject({
      status: 'consensus',
      singleSource: false,
      freshCount: 2,
      reachable: true,
      consensus: {
        rtt: { open: 200 },
        nips: ['1', '40'],
        networks: ['clearnet'],
        relayTypes: ['General', 'PrivateInbox'],
        requirements: [
          { key: 'auth', value: true },
          { key: 'payment', value: false },
        ],
      },
    });

    const noData = summarizeRelayLiveness({
      relayUrl: RELAY,
      discoveries: [reportA],
      nowMs: now + 25 * 3600 * 1000,
    });
    expect(noData).toMatchObject({ status: 'no-data', freshCount: 0, consensus: null, reachable: null });
    expect(noData.warnings.join(' ')).toMatch(/absence/i);
  });

  it('uses the newest report per monitor and ignores other relays', () => {
    const staleA = parseRelayDiscoveryEvent(discoveryEvent({
      pubkey: MONITOR_A,
      created_at: 1_699_999_000,
      tags: [['d', 'wss://relay.example.com'], ['rtt-open', '999']],
    }))!;
    const otherRelay = parseRelayDiscoveryEvent(discoveryEvent({
      pubkey: MONITOR_B,
      tags: [['d', 'wss://other.example.com'], ['rtt-open', '50']],
    }))!;
    const summary = summarizeRelayLiveness({
      relayUrl: RELAY,
      discoveries: [staleA, reportA, reportB, otherRelay],
      nowMs: now,
    });
    expect(summary.reports).toHaveLength(2);
    expect(summary.reports.find((r) => r.monitorPubkey === MONITOR_A)?.discovery.rtt.open).toBe(100);
    expect(summary.freshCount).toBe(2);
  });

  it('discards a batch that marks an unreasonable proportion of relays down', () => {
    const noRtt = (relay: string, monitor: string, id: string): RelayDiscovery => parseRelayDiscoveryEvent(
      discoveryEvent({
        id,
        pubkey: monitor,
        tags: [['d', relay]],
      }),
    )!;
    const relayUrls = [1, 2, 3, 4].map((n) => `wss://relay${n}.example.com/`);
    const discoveries = relayUrls.flatMap((relay, index) => [
      noRtt(relay, MONITOR_A, `${index}a`.padStart(64, '0')),
      noRtt(relay, MONITOR_B, `${index}b`.padStart(64, '0')),
    ]);
    const result = summarizeLivenessBatch({ relayUrls, discoveries, nowMs: now });
    expect(result.suppressed).toBe(true);
    expect(result.reason).toMatch(/mass-down/i);
    expect(result.summaries.every((summary) => summary.reachable === null)).toBe(true);
    expect(result.summaries[0].warnings.join(' ')).toMatch(/Mass-down guard/i);

    const small = applyMassDownGuard(result.summaries.slice(0, 2).map((summary) => ({ ...summary, reachable: false })));
    expect(small.suppressed).toBe(false);
    expect(small.summaries.filter((summary) => summary.reachable === false)).toHaveLength(2);
  });

  it('builds a normalized #d discovery filter and rejects blocked relays', () => {
    expect(buildRelayDiscoveryFilter('WSS://Relay.Example.com:443')).toEqual({
      kinds: [RELAY_DISCOVERY_KIND],
      '#d': [RELAY],
      limit: 100,
    });
    expect(buildRelayDiscoveryFilter('wss://relay.bchnostr.com')).toBeNull();
    expect(buildRelayDiscoveryFilter('not a url')).toBeNull();
  });
});
