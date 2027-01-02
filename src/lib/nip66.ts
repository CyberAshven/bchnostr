// NIP-66 Relay Liveness Monitoring.
//
// Pure strict parsers for kind 30166 discovery reports and kind 10166 monitor
// announcements, per-monitor freshness, consensus summaries and mass-down
// protection. Monitoring data is advisory only; its absence never changes a
// relay connection or enabled relay list.

import type { Filter } from 'nostr-tools';
import { normalizeRelayUrl } from './relayPolicy';
import { normalizeRelayInfo, type RelayInfo } from './nip11';

export const RELAY_DISCOVERY_KIND = 30166;
export const RELAY_MONITOR_KIND = 10166;

export const DEFAULT_MONITOR_FREQUENCY_SECONDS = 3600;
export const DEFAULT_DISCOVERY_FRESHNESS_MS = 24 * 60 * 60 * 1000;
export const MONITOR_FRESHNESS_INTERVALS = 3;
export const MIN_FRESHNESS_WINDOW_MS = 5 * 60 * 1000;
export const MAX_RTT_MS = 600000;
export const MASS_DOWN_MIN_RELAYS = 3;
export const MASS_DOWN_MAX_RATIO = 0.5;

const MAX_TAGS = 512;
const MAX_TAG_ITEMS = 64;
const MAX_TAG_STRING = 4096;
const MAX_TOTAL_TAG_BYTES = 200000;
const MAX_CONTENT = 65536;

export interface RelayRtt {
  open?: number;
  read?: number;
  write?: number;
}

export interface RelayRequirement {
  key: string;
  value: boolean;
}

export interface RelayKindSupport {
  kind: number;
  accepted: boolean;
}

export interface RelayDiscovery {
  kind: typeof RELAY_DISCOVERY_KIND;
  d: string;
  relayUrl: string | null;
  identifierPubkey: string | null;
  rtt: RelayRtt;
  networks: string[];
  relayTypes: string[];
  nips: string[];
  unsupportedNips: string[];
  requirements: RelayRequirement[];
  topics: string[];
  kinds: RelayKindSupport[];
  geohashes: string[];
  nip11?: RelayInfo;
  createdAt: number;
  id?: string;
  monitorPubkey?: string;
}

export interface RelayMonitorTimeout {
  test?: string;
  timeoutMs: number;
}

export interface RelayMonitorAnnouncement {
  kind: typeof RELAY_MONITOR_KIND;
  frequency?: number;
  timeouts: RelayMonitorTimeout[];
  checks: string[];
  geohashes: string[];
  createdAt: number;
  id?: string;
  pubkey?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isHex64(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 8640000000000;
}

function validateTagsBounds(value: unknown): value is string[][] {
  if (!Array.isArray(value) || value.length > MAX_TAGS) return false;
  let total = 0;
  for (const tag of value) {
    if (!Array.isArray(tag) || tag.length === 0 || tag.length > MAX_TAG_ITEMS) return false;
    for (const item of tag) {
      if (typeof item !== 'string' || item.length > MAX_TAG_STRING) return false;
      total += item.length;
      if (total > MAX_TOTAL_TAG_BYTES) return false;
    }
  }
  return true;
}

interface EventCore {
  kind: number;
  tags: string[][];
  content: string;
  createdAt: number;
  id?: string;
  pubkey?: string;
}

function readEventCore(event: unknown, expectedKind: number): EventCore | null {
  if (!isRecord(event)) return null;
  if (event.kind !== expectedKind) return null;
  if (!validateTagsBounds(event.tags)) return null;
  if (typeof event.content !== 'string' || event.content.length > MAX_CONTENT) return null;
  if (!isTimestamp(event.created_at)) return null;
  const core: EventCore = {
    kind: expectedKind,
    tags: event.tags,
    content: event.content,
    createdAt: event.created_at,
  };
  if (event.id !== undefined) {
    if (!isHex64(event.id)) return null;
    core.id = event.id.toLowerCase();
  }
  if (event.pubkey !== undefined) {
    if (!isHex64(event.pubkey)) return null;
    core.pubkey = event.pubkey.toLowerCase();
  }
  return core;
}

function tagsNamed(tags: readonly string[][], name: string): string[][] {
  return tags.filter((tag) => tag[0] === name);
}

export function parseRttValue(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(trimmed)) return null;
  const ms = Number(trimmed);
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_RTT_MS) return null;
  return ms;
}

function parseGeohash(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return /^[0-9a-z]{1,12}$/.test(value) ? value : null;
}

export function parseRelayDiscoveryEvent(event: unknown): RelayDiscovery | null {
  const core = readEventCore(event, RELAY_DISCOVERY_KIND);
  if (!core) return null;
  const tags = core.tags;

  const dTags = tagsNamed(tags, 'd');
  if (dTags.length !== 1 || dTags[0].length < 2 || typeof dTags[0][1] !== 'string') return null;
  const rawD = dTags[0][1].trim();
  if (!rawD) return null;
  let d: string;
  let relayUrl: string | null = null;
  let identifierPubkey: string | null = null;
  if (isHex64(rawD)) {
    identifierPubkey = rawD.toLowerCase();
    d = identifierPubkey;
  } else {
    const normalized = normalizeRelayUrl(rawD);
    if (!normalized) return null;
    relayUrl = normalized;
    d = normalized;
  }

  const rtt: RelayRtt = {};
  for (const tag of tags) {
    if (tag[0] !== 'rtt-open' && tag[0] !== 'rtt-read' && tag[0] !== 'rtt-write') continue;
    if (tag.length < 2) return null;
    const value = parseRttValue(tag[1]);
    if (value === null) return null;
    const key = tag[0] === 'rtt-open' ? 'open' : tag[0] === 'rtt-read' ? 'read' : 'write';
    const existing = rtt[key];
    rtt[key] = existing === undefined ? value : Math.min(existing, value);
  }

  const networks: string[] = [];
  for (const tag of tagsNamed(tags, 'n')) {
    for (const raw of tag.slice(1)) {
      if (typeof raw !== 'string') return null;
      const value = raw.trim().toLowerCase();
      if (!/^[a-z0-9_-]{1,32}$/.test(value)) return null;
      if (!networks.includes(value)) networks.push(value);
      if (networks.length > 16) return null;
    }
  }

  const relayTypes: string[] = [];
  for (const tag of tagsNamed(tags, 'T')) {
    for (const raw of tag.slice(1)) {
      if (typeof raw !== 'string') return null;
      const value = raw.trim();
      if (!/^[A-Z][A-Za-z0-9]{0,63}$/.test(value)) return null;
      if (!relayTypes.includes(value)) relayTypes.push(value);
      if (relayTypes.length > 32) return null;
    }
  }

  const nips: string[] = [];
  const unsupportedNips: string[] = [];
  for (const tag of tagsNamed(tags, 'N')) {
    for (const raw of tag.slice(1)) {
      if (typeof raw !== 'string') return null;
      const trimmed = raw.trim();
      const negated = trimmed.startsWith('!');
      const value = negated ? trimmed.slice(1) : trimmed;
      if (!/^[A-Za-z0-9-]{1,16}$/.test(value)) return null;
      const target = negated ? unsupportedNips : nips;
      if (!target.includes(value)) target.push(value);
      if (nips.length + unsupportedNips.length > 128) return null;
    }
  }

  const requirements: RelayRequirement[] = [];
  for (const tag of tagsNamed(tags, 'R')) {
    for (const raw of tag.slice(1)) {
      if (typeof raw !== 'string') return null;
      const trimmed = raw.trim();
      const negated = trimmed.startsWith('!');
      const key = negated ? trimmed.slice(1) : trimmed;
      if (!/^[a-z0-9_-]{1,32}$/.test(key)) return null;
      const existing = requirements.find((req) => req.key === key);
      if (existing) {
        if (existing.value !== !negated) return null;
      } else {
        requirements.push({ key, value: !negated });
        if (requirements.length > 64) return null;
      }
    }
  }

  const topics: string[] = [];
  for (const tag of tagsNamed(tags, 't')) {
    for (const raw of tag.slice(1)) {
      if (typeof raw !== 'string') return null;
      const value = raw.trim();
      if (!value || value.length > 64 || hasControlChars(value)) return null;
      if (!topics.includes(value)) topics.push(value);
      if (topics.length > 100) return null;
    }
  }

  const kinds: RelayKindSupport[] = [];
  for (const tag of tagsNamed(tags, 'k')) {
    for (const raw of tag.slice(1)) {
      if (typeof raw !== 'string') return null;
      const trimmed = raw.trim();
      const negated = trimmed.startsWith('!');
      const numeric = negated ? trimmed.slice(1) : trimmed;
      if (!/^\d+$/.test(numeric)) return null;
      const kind = Number(numeric);
      if (!Number.isInteger(kind) || kind < 0 || kind > 65535) return null;
      if (!kinds.some((item) => item.kind === kind && item.accepted === !negated)) {
        kinds.push({ kind, accepted: !negated });
      }
      if (kinds.length > 256) return null;
    }
  }

  const geohashes: string[] = [];
  for (const tag of tagsNamed(tags, 'g')) {
    if (tag.length < 2) return null;
    const geohash = parseGeohash(tag[1]);
    if (!geohash) return null;
    if (!geohashes.includes(geohash)) geohashes.push(geohash);
    if (geohashes.length > 16) return null;
  }

  let nip11: RelayInfo | undefined;
  if (core.content.trim()) {
    try {
      const parsed: unknown = JSON.parse(core.content);
      if (isRecord(parsed)) nip11 = normalizeRelayInfo(parsed);
    } catch {
      nip11 = undefined;
    }
  }

  const result: RelayDiscovery = {
    kind: RELAY_DISCOVERY_KIND,
    d,
    relayUrl,
    identifierPubkey,
    rtt,
    networks,
    relayTypes,
    nips,
    unsupportedNips,
    requirements,
    topics,
    kinds,
    geohashes,
    createdAt: core.createdAt,
  };
  if (nip11) result.nip11 = nip11;
  if (core.id) result.id = core.id;
  if (core.pubkey) result.monitorPubkey = core.pubkey;
  return result;
}

function parsePositiveInt(value: unknown, max: number): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0 || num > max) return null;
  return num;
}

function parseTestName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().toLowerCase();
  return /^[a-z0-9_-]{1,32}$/.test(cleaned) ? cleaned : null;
}

export function parseMonitorAnnouncement(event: unknown): RelayMonitorAnnouncement | null {
  const core = readEventCore(event, RELAY_MONITOR_KIND);
  if (!core) return null;
  const tags = core.tags;

  let frequency: number | undefined;
  const frequencyTags = tagsNamed(tags, 'frequency');
  if (frequencyTags.length > 1) return null;
  if (frequencyTags.length === 1) {
    if (frequencyTags[0].length < 2) return null;
    const parsed = parsePositiveInt(frequencyTags[0][1], 30 * 24 * 3600);
    if (parsed === null) return null;
    frequency = parsed;
  }

  const timeouts: RelayMonitorTimeout[] = [];
  for (const tag of tagsNamed(tags, 'timeout')) {
    if (tag.length < 2) return null;
    const first = tag[1].trim();
    const second = tag[2]?.trim();
    let msRaw: string;
    let test: string | undefined;
    if (/^\d+$/.test(first)) {
      msRaw = first;
      if (second !== undefined && second !== '') {
        const parsedTest = parseTestName(second);
        if (!parsedTest) return null;
        test = parsedTest;
      }
    } else if (second !== undefined && /^\d+$/.test(second)) {
      const parsedTest = parseTestName(first);
      if (!parsedTest) return null;
      test = parsedTest;
      msRaw = second;
    } else {
      return null;
    }
    const timeoutMs = parsePositiveInt(msRaw, MAX_RTT_MS);
    if (timeoutMs === null) return null;
    const entry: RelayMonitorTimeout = { timeoutMs };
    if (test) entry.test = test;
    timeouts.push(entry);
    if (timeouts.length > 64) return null;
  }

  const checks: string[] = [];
  for (const tag of tagsNamed(tags, 'c')) {
    for (const raw of tag.slice(1)) {
      if (typeof raw !== 'string') return null;
      const value = raw.trim();
      if (value !== value.toLowerCase() || !/^[a-z0-9_-]{1,32}$/.test(value)) return null;
      if (!checks.includes(value)) checks.push(value);
      if (checks.length > 64) return null;
    }
  }

  const geohashes: string[] = [];
  for (const tag of tagsNamed(tags, 'g')) {
    if (tag.length < 2) return null;
    const geohash = parseGeohash(tag[1]);
    if (!geohash) return null;
    if (!geohashes.includes(geohash)) geohashes.push(geohash);
    if (geohashes.length > 16) return null;
  }

  const result: RelayMonitorAnnouncement = {
    kind: RELAY_MONITOR_KIND,
    timeouts,
    checks,
    geohashes,
    createdAt: core.createdAt,
  };
  if (frequency !== undefined) result.frequency = frequency;
  if (core.id) result.id = core.id;
  if (core.pubkey) result.pubkey = core.pubkey;
  return result;
}

/** Canonical normalized relay URL used for NIP-66 `#d` queries. */
export function normalizeMonitorRelayUrl(relayUrl: string): string | null {
  return normalizeRelayUrl(relayUrl);
}

/** Filter querying kind 30166 discovery reports by one normalized configured relay. */
export function buildRelayDiscoveryFilter(relayUrl: string): Filter | null {
  const normalized = normalizeMonitorRelayUrl(relayUrl);
  if (!normalized) return null;
  return { kinds: [RELAY_DISCOVERY_KIND], '#d': [normalized], limit: 100 };
}

export function monitorFreshnessWindowMs(announcement?: RelayMonitorAnnouncement | null): number {
  if (announcement?.frequency && announcement.frequency > 0) {
    return Math.max(announcement.frequency * 1000 * MONITOR_FRESHNESS_INTERVALS, MIN_FRESHNESS_WINDOW_MS);
  }
  return DEFAULT_DISCOVERY_FRESHNESS_MS;
}

export function isDiscoveryFresh(
  discovery: RelayDiscovery,
  announcement?: RelayMonitorAnnouncement | null,
  nowMs = Date.now(),
): boolean {
  const createdAtMs = discovery.createdAt * 1000;
  if (!Number.isFinite(createdAtMs)) return false;
  if (createdAtMs > nowMs + 5 * 60 * 1000) return false;
  const ageMs = nowMs - createdAtMs;
  return ageMs <= monitorFreshnessWindowMs(announcement);
}

export interface RelayMonitorReport {
  monitorPubkey: string;
  discovery: RelayDiscovery;
  announcement?: RelayMonitorAnnouncement;
  ageSeconds: number;
  fresh: boolean;
}

export interface RelayLivenessConsensus {
  rtt: RelayRtt;
  networks: string[];
  relayTypes: string[];
  nips: string[];
  requirements: RelayRequirement[];
  topics: string[];
}

export interface RelayLivenessSummary {
  relayUrl: string;
  reports: RelayMonitorReport[];
  freshReports: RelayMonitorReport[];
  freshCount: number;
  sources: number;
  status: 'no-data' | 'single-source' | 'consensus';
  singleSource: boolean;
  consensus: RelayLivenessConsensus | null;
  reachable: boolean | null;
  warnings: string[];
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[middle - 1] + sorted[middle]) / 2 * 100) / 100
    : sorted[middle];
}

function consensusRtt(reports: RelayMonitorReport[]): RelayRtt {
  const open = reports.map((r) => r.discovery.rtt.open).filter((v): v is number => v !== undefined);
  const read = reports.map((r) => r.discovery.rtt.read).filter((v): v is number => v !== undefined);
  const write = reports.map((r) => r.discovery.rtt.write).filter((v): v is number => v !== undefined);
  const result: RelayRtt = {};
  const openMedian = median(open);
  const readMedian = median(read);
  const writeMedian = median(write);
  if (openMedian !== undefined) result.open = openMedian;
  if (readMedian !== undefined) result.read = readMedian;
  if (writeMedian !== undefined) result.write = writeMedian;
  return result;
}

function unionValues<T>(lists: T[][]): T[] {
  const result: T[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (!result.includes(item)) result.push(item);
    }
  }
  return result;
}

export function summarizeRelayLiveness(input: {
  relayUrl: string;
  discoveries: readonly RelayDiscovery[];
  announcements?: readonly RelayMonitorAnnouncement[];
  nowMs?: number;
}): RelayLivenessSummary {
  const normalizedRelay = normalizeMonitorRelayUrl(input.relayUrl) ?? input.relayUrl;
  const nowMs = input.nowMs ?? Date.now();
  const announcementByMonitor = new Map<string, RelayMonitorAnnouncement>();
  for (const announcement of input.announcements ?? []) {
    if (!announcement.pubkey) continue;
    const existing = announcementByMonitor.get(announcement.pubkey);
    if (!existing || announcement.createdAt > existing.createdAt
      || (announcement.createdAt === existing.createdAt && (announcement.id ?? '') > (existing.id ?? ''))) {
      announcementByMonitor.set(announcement.pubkey, announcement);
    }
  }

  const latestByMonitor = new Map<string, RelayDiscovery>();
  for (const discovery of input.discoveries) {
    if (!discovery.monitorPubkey) continue;
    if (discovery.relayUrl !== normalizedRelay) continue;
    const existing = latestByMonitor.get(discovery.monitorPubkey);
    if (!existing || discovery.createdAt > existing.createdAt
      || (discovery.createdAt === existing.createdAt && (discovery.id ?? '') > (existing.id ?? ''))) {
      latestByMonitor.set(discovery.monitorPubkey, discovery);
    }
  }

  const reports: RelayMonitorReport[] = [];
  for (const [monitorPubkey, discovery] of latestByMonitor) {
    const announcement = announcementByMonitor.get(monitorPubkey);
    const ageSeconds = Math.max(0, Math.floor((nowMs - discovery.createdAt * 1000) / 1000));
    const fresh = isDiscoveryFresh(discovery, announcement, nowMs);
    const report: RelayMonitorReport = { monitorPubkey, discovery, ageSeconds, fresh };
    if (announcement) report.announcement = announcement;
    reports.push(report);
  }
  reports.sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.discovery.createdAt - a.discovery.createdAt);

  const freshReports = reports.filter((report) => report.fresh);
  const warnings: string[] = [];
  if (freshReports.length === 0) {
    const summary: RelayLivenessSummary = {
      relayUrl: normalizedRelay,
      reports,
      freshReports,
      freshCount: 0,
      sources: reports.length,
      status: 'no-data',
      singleSource: false,
      consensus: null,
      reachable: null,
      warnings: ['No fresh liveness reports. Absence of monitoring data never changes relay connectivity.'],
    };
    return summary;
  }
  if (freshReports.length === 1) {
    const summary: RelayLivenessSummary = {
      relayUrl: normalizedRelay,
      reports,
      freshReports,
      freshCount: 1,
      sources: reports.length,
      status: 'single-source',
      singleSource: true,
      consensus: null,
      reachable: null,
      warnings: ['Single-source data only: no consensus is claimed and it is not treated as down.'],
    };
    return summary;
  }

  const consensus: RelayLivenessConsensus = {
    rtt: consensusRtt(freshReports),
    networks: unionValues(freshReports.map((report) => report.discovery.networks)),
    relayTypes: unionValues(freshReports.map((report) => report.discovery.relayTypes)),
    nips: unionValues(freshReports.map((report) => report.discovery.nips)),
    requirements: [],
    topics: unionValues(freshReports.map((report) => report.discovery.topics)),
  };
  const requirementKeys = unionValues(freshReports.map((report) => report.discovery.requirements.map((req) => req.key)));
  for (const key of requirementKeys) {
    let trueVotes = 0;
    let falseVotes = 0;
    for (const report of freshReports) {
      const req = report.discovery.requirements.find((item) => item.key === key);
      if (!req) continue;
      if (req.value) trueVotes += 1;
      else falseVotes += 1;
    }
    if (trueVotes + falseVotes > 0) {
      consensus.requirements.push({ key, value: trueVotes >= falseVotes });
    }
  }

  const withAnyRtt = freshReports.filter((report) => (
    report.discovery.rtt.open !== undefined
    || report.discovery.rtt.read !== undefined
    || report.discovery.rtt.write !== undefined
  )).length;
  let reachable: boolean | null = null;
  if (withAnyRtt === freshReports.length) reachable = true;
  else if (withAnyRtt === 0) reachable = false;
  if (reachable === false) {
    warnings.push('Multiple monitors report no RTT values; treat this as advisory only.');
  }

  return {
    relayUrl: normalizedRelay,
    reports,
    freshReports,
    freshCount: freshReports.length,
    sources: reports.length,
    status: 'consensus',
    singleSource: false,
    consensus,
    reachable,
    warnings,
  };
}

/**
 * Discard a batch result that would mark an unreasonable proportion of relays
 * as down/unreachable (for example during a monitor outage).
 */
export function applyMassDownGuard(
  summaries: readonly RelayLivenessSummary[],
  options: { minRelays?: number; maxDownRatio?: number } = {},
): { summaries: RelayLivenessSummary[]; suppressed: boolean; reason?: string } {
  const minRelays = options.minRelays ?? MASS_DOWN_MIN_RELAYS;
  const maxDownRatio = options.maxDownRatio ?? MASS_DOWN_MAX_RATIO;
  const total = summaries.length;
  const downCount = summaries.filter((summary) => summary.reachable === false).length;
  if (total >= minRelays && downCount / total >= maxDownRatio) {
    const reason = `${downCount}/${total} relays had consensus no-RTT reports; mass-down guard suppressed the batch`;
    return {
      summaries: summaries.map((summary) => summary.reachable === false
        ? {
          ...summary,
          reachable: null,
          warnings: [...summary.warnings, 'Mass-down guard active: result discarded until monitors recover.'],
        }
        : summary),
      suppressed: true,
      reason,
    };
  }
  return { summaries: [...summaries], suppressed: false };
}

export function summarizeLivenessBatch(input: {
  relayUrls: readonly string[];
  discoveries: readonly RelayDiscovery[];
  announcements?: readonly RelayMonitorAnnouncement[];
  nowMs?: number;
  minRelays?: number;
  maxDownRatio?: number;
}): { summaries: RelayLivenessSummary[]; suppressed: boolean; reason?: string } {
  const summaries = input.relayUrls.map((relayUrl) => summarizeRelayLiveness({
    relayUrl,
    discoveries: input.discoveries,
    announcements: input.announcements,
    nowMs: input.nowMs,
  }));
  return applyMassDownGuard(summaries, {
    minRelays: input.minRelays,
    maxDownRatio: input.maxDownRatio,
  });
}
