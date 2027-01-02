import { useEffect, useSyncExternalStore, useCallback } from 'react';
import { SimplePool, type Event } from 'nostr-tools';
import { getReadRelays, getLocalEvents } from './useNostrPublish';
import { getCachedMatching, recordEvents } from '../lib/eventCache';
import {
  SLASH_COMMAND_KIND,
  INSTALLED_COMMANDS_KIND,
  parseSlashCommand,
  parseInstalledCommands,
  type SlashCommandDef,
  type InstalledCommandRef,
} from '../lib/nipCD';

const CACHE_TTL_MS = 60_000;

interface SlashCommandState {
  definitions: SlashCommandDef[];
  installed: InstalledCommandRef[];
  installedPubkey: string;
  loading: boolean;
  loadedAt: number;
  version: number;
}

let state: SlashCommandState = {
  definitions: [],
  installed: [],
  installedPubkey: '',
  loading: false,
  loadedAt: 0,
  version: 0,
};

const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;

function emit(patch: Partial<SlashCommandState>) {
  state = { ...state, ...patch, version: state.version + 1 };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): SlashCommandState {
  return state;
}

function collectLocalEvents(pubkey?: string): Event[] {
  let cached: Event[] = [];
  try {
    cached = getCachedMatching([{ kinds: [SLASH_COMMAND_KIND], limit: 300 }]);
    if (pubkey) {
      cached = [
        ...cached,
        ...getCachedMatching([{ kinds: [INSTALLED_COMMANDS_KIND], authors: [pubkey], limit: 5 }]),
      ];
    }
  } catch {
    // Cache unavailable — local published events still work.
  }
  const local = getLocalEvents().filter((ev) => ev.kind === SLASH_COMMAND_KIND
    || (!!pubkey && ev.kind === INSTALLED_COMMANDS_KIND && ev.pubkey === pubkey));
  const seen = new Set<string>();
  const out: Event[] = [];
  for (const ev of [...local, ...cached]) {
    if (!ev || typeof ev.id !== 'string' || seen.has(ev.id)) continue;
    seen.add(ev.id);
    out.push(ev);
  }
  return out;
}

function definitionsFromEvents(events: Event[]): SlashCommandDef[] {
  const newest = new Map<string, SlashCommandDef>();
  for (const event of events) {
    const def = parseSlashCommand(event);
    if (!def) continue;
    const key = `${def.pubkey}:${def.d}`;
    const existing = newest.get(key);
    if (!existing || def.createdAt > existing.createdAt ||
      (def.createdAt === existing.createdAt
        && (def.eventId || '\uffff') < (existing.eventId || '\uffff'))) {
      newest.set(key, def);
    }
  }
  return [...newest.values()].sort((a, b) => {
    if (a.command !== b.command) return a.command.localeCompare(b.command);
    return a.title.localeCompare(b.title);
  });
}

function installedFromEvents(events: Event[]): InstalledCommandRef[] {
  let latest: Event | null = null;
  for (const event of events) {
    if (event.kind !== INSTALLED_COMMANDS_KIND) continue;
    if (!latest || event.created_at > latest.created_at ||
      (event.created_at === latest.created_at && event.id < latest.id)) {
      latest = event;
    }
  }
  if (!latest) return [];
  return parseInstalledCommands(latest) || [];
}

async function loadSlashCommands(pubkey: string | undefined, force = false): Promise<void> {
  const targetPubkey = pubkey?.toLowerCase() || '';
  if (!force && state.loadedAt && Date.now() - state.loadedAt < CACHE_TTL_MS
    && state.installedPubkey === targetPubkey) {
    return;
  }
  if (inflight) return inflight;

  emit({ loading: true });
  const task = (async () => {
    let fetched: Event[] = [];
    try {
      const relays = getReadRelays();
      if (typeof WebSocket !== 'undefined' && relays.length > 0) {
        const pool = new SimplePool();
        try {
          const [defs, installed] = await Promise.all([
            pool.querySync(relays, { kinds: [SLASH_COMMAND_KIND], limit: 300 }, { maxWait: 2500 }),
            targetPubkey
              ? pool.querySync(relays, { kinds: [INSTALLED_COMMANDS_KIND], authors: [targetPubkey], limit: 5 }, { maxWait: 2500 })
              : Promise.resolve([] as Event[]),
          ]);
          fetched = [...defs, ...installed];
        } finally {
          try { pool.destroy(); } catch { /* ignore */ }
        }
      }
    } catch {
      // Offline / relay failure: fall back to local cache.
    }
    if (fetched.length > 0) {
      // Persist fetched 31992/10992 into the shared event cache so the next
      // offline load has slash command definitions and installed lists.
      recordEvents(fetched);
    }
    const events = [...fetched, ...collectLocalEvents(targetPubkey || undefined)];
    emit({
      definitions: definitionsFromEvents(events),
      installed: targetPubkey ? installedFromEvents(events) : [],
      installedPubkey: targetPubkey,
      loadedAt: Date.now(),
      loading: false,
    });
  })();

  const wrapped = task.finally(() => {
    if (inflight === wrapped) inflight = null;
  });
  inflight = wrapped;
  return wrapped;
}

/** Force a reload of definitions/installed list (e.g. after publishing). */
export function refreshSlashCommands(pubkey?: string): Promise<void> {
  return loadSlashCommands(pubkey, true);
}

/** Update the cached definitions/installed list (used by pages and tests). */
export function setSlashCommandsCache(
  definitions: SlashCommandDef[],
  installed: InstalledCommandRef[] = [],
  installedPubkey = '',
): void {
  emit({
    definitions: [...definitions],
    installed: [...installed],
    installedPubkey: installedPubkey.toLowerCase(),
    loadedAt: Date.now(),
    loading: false,
  });
}

export function setInstalledCommandsCache(pubkey: string, installed: InstalledCommandRef[]): void {
  emit({
    installed: [...installed],
    installedPubkey: pubkey.toLowerCase(),
    loadedAt: state.loadedAt || Date.now(),
  });
}

export function useSlashCommands(pubkey?: string) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const targetPubkey = pubkey?.toLowerCase() || '';

  useEffect(() => {
    const stale = !state.loadedAt || Date.now() - state.loadedAt > CACHE_TTL_MS;
    const installedStale = !!targetPubkey && state.installedPubkey !== targetPubkey;
    if (stale || installedStale) {
      void loadSlashCommands(targetPubkey || undefined);
    }
  }, [targetPubkey, snapshot.loadedAt, snapshot.installedPubkey]);

  const refresh = useCallback(() => {
    return loadSlashCommands(targetPubkey || undefined, true);
  }, [targetPubkey]);

  const installed = targetPubkey && snapshot.installedPubkey === targetPubkey ? snapshot.installed : [];
  const loading = snapshot.loading && snapshot.definitions.length === 0;

  return {
    definitions: snapshot.definitions,
    installed,
    installedSet: new Set(installed.map((i) => i.address)),
    loading,
    refresh,
  };
}
