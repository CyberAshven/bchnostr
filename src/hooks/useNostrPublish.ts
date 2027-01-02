import { useCallback } from 'react';
import { getEventHash, SimplePool, verifyEvent, type UnsignedEvent, type Event } from 'nostr-tools';
import { answerRelayAuth } from '../lib/relayAuth';
import { isLocalOnlyRelayList, isRelayAllowed } from '../lib/relayPolicy';
import { MAX_BROWSER_POW_DIFFICULTY, mineEventPow, readNonceTag } from '../lib/nip13';

// ── Client identification tag (NIP-89) ─────────────────────────────
// Full NIP-89 client tag: ["client", name, handler-address, relay-hint]
// The handler address points to the published kind:31990 app descriptor
// so other clients can look up BCHNostr and redirect users here.
const CLIENT_TAG = [
  'client',
  'BCHNostr',
];

// Kinds that should carry the client tag — content the user authored.
// Excludes reactions (7), reposts (6), DMs (4/14), deletes (5),
// profile metadata (0), contact lists (3), zap receipts (9735),
// live chat (1311), poll votes (1018), signals (25050), auth (27235),
// and utility addressable events (30078 — boosts, referrals, faucet, etc.).
const CLIENT_TAG_KINDS = new Set([
  1,      // Short text note (posts, replies)
  1010,   // Short note edit (NIP-41 draft, PR #1090)
  11,     // NIP-7D forum thread
  20,     // Picture-first event (NIP-68)
  24,     // Public message (NIP-A4)
  54,     // Podcast episode (NIP-F4)
  64,     // Chess PGN (NIP-64)
  22,     // Short video (Cash Clips)
  21,     // Video event
  818,    // NIP-54 wiki merge request
  1068,   // Poll
  1111,   // NIP-22 comment / community post
  1222,   // Voice message root (NIP-A0)
  1244,   // Voice message reply (NIP-A0)
  1337,   // Code snippet (NIP-C0)
  1617,   // NIP-34 patch
  1618,   // NIP-34 pull request
  1619,   // NIP-34 PR update
  1621,   // NIP-34 issue
  1630,   // NIP-34 status open
  1631,   // NIP-34 status applied/merged/resolved
  1632,   // NIP-34 status closed
  1633,   // NIP-34 status draft
  9802,   // Highlight (NIP-84)
  38383,  // P2P order (NIP-69)
  30023,  // Long-form article / blog / job listing / merchant listing
  30024,  // Draft article
  30100,  // P2P exchange offer
  30311,  // Live stream
  30312,  // Audio space
  30402,  // Marketplace listing (classifieds)
  30617,  // NIP-34 repository announcement
  30618,  // NIP-34 repository state
  30818,  // NIP-54 wiki article
  30819,  // NIP-54 wiki redirect
  31992,  // NIP-CD slash command definition
  34235,  // Addressable video
  34236,  // Addressable short video
  34550,  // Community definition
]);

const DEFAULT_RELAYS = [
  'wss://nos.lol',
  'wss://relay.primal.net',
  // Ditto indexes all tags (not just single-letter), so it improves coverage
  // for our #t discovery queries. Community-endorsed as a healthy relay.
  'wss://relay.ditto.pub',
];

// Relay URL policy lives in lib/relayPolicy so NIP-17/MLS wire modules use
// the same blocklist. Re-exported here for existing callers.
export { isRelayAllowed } from '../lib/relayPolicy';

// ── Local event store — persisted in localStorage ─────────────────
// Ensures your own posts show up even if relays lose them
const LOCAL_EVENTS_KEY = 'bchnostr:local-events';
const LOCAL_EVENTS_MAX_AGE = 7 * 86400 * 1000; // 7 days

// Replaceable event kinds — only the newest per author+kind should be kept locally
function isLocalReplaceable(kind: number): boolean {
  return kind === 0 || kind === 3 || (kind >= 10000 && kind < 20000);
}
function isLocalParamReplaceable(kind: number): boolean {
  return kind >= 30000 && kind < 40000;
}

/**
 * Prune replaceable events from the local store: for each author+kind
 * (or author+kind+d for param-replaceable), keep only the newest event.
 * This prevents stale kind 3 (contact list) events from contaminating
 * follow list queries with outdated data.
 */
function pruneReplaceableEvents(events: Event[]): Event[] {
  const replaceableNewest = new Map<string, Event>();
  const result: Event[] = [];

  for (const ev of events) {
    if (isLocalReplaceable(ev.kind)) {
      const key = `${ev.kind}:${ev.pubkey}`;
      const existing = replaceableNewest.get(key);
      if (!existing || ev.created_at > existing.created_at) {
        replaceableNewest.set(key, ev);
      }
    } else if (isLocalParamReplaceable(ev.kind)) {
      const dTag = ev.tags?.find((t: string[]) => t[0] === 'd')?.[1] || '';
      const key = `${ev.kind}:${ev.pubkey}:${dTag}`;
      const existing = replaceableNewest.get(key);
      if (!existing || ev.created_at > existing.created_at) {
        replaceableNewest.set(key, ev);
      }
    } else {
      result.push(ev); // Regular events kept as-is
    }
  }

  // Add only the newest replaceable events
  for (const ev of replaceableNewest.values()) {
    result.push(ev);
  }

  return result;
}

let localEvents: Event[] = (() => {
  try {
    const raw = localStorage.getItem(LOCAL_EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Event[];
    // Prune events older than 7 days, then prune replaceable duplicates
    const cutoff = Date.now() / 1000 - 7 * 86400;
    return pruneReplaceableEvents(parsed.filter(e => e.created_at > cutoff));
  } catch { return []; }
})();

function saveLocalEvents() {
  try {
    // Keep last 50 events, max 7 days old, with replaceable dedup
    const cutoff = Date.now() / 1000 - 7 * 86400;
    const pruned = pruneReplaceableEvents(localEvents.filter(e => e.created_at > cutoff));
    const trimmed = pruned.slice(0, 50);
    localStorage.setItem(LOCAL_EVENTS_KEY, JSON.stringify(trimmed));
  } catch {}
}

export function getLocalEvents(): Event[] {
  return localEvents;
}

/** Collect NIP-65 inbox (read) relays from kind 10002 relay-list events. */
export function collectNip65InboxRelays(events: Event[]): string[] {
  const relays = new Set<string>();
  for (const event of events) {
    if (event.kind !== 10002) continue;
    for (const tag of event.tags || []) {
      if (tag[0] !== 'r' || typeof tag[1] !== 'string') continue;
      const marker = (tag[2] || '').toLowerCase();
      if (marker && !marker.includes('read')) continue;
      if (!/^wss?:\/\//i.test(tag[1])) continue;
      if (!isRelayAllowed(tag[1])) continue;
      relays.add(tag[1]);
    }
  }
  return [...relays];
}

async function fetchRecipientInboxRelays(pubkeys: string[], seedRelays: string[]): Promise<string[]> {
  const authors = [...new Set(
    pubkeys
      .map((pubkey) => pubkey.toLowerCase())
      .filter((pubkey) => /^[0-9a-f]{64}$/.test(pubkey)),
  )];
  if (authors.length === 0) return [];
  const localOnly = isLocalOnlyRelayList(seedRelays);
  const seed = [...new Set([
    ...seedRelays,
    ...(localOnly ? [] : ['wss://purplepag.es']),
  ].filter((url) => isRelayAllowed(url)))];
  const pool = new SimplePool();
  try {
    const events = await pool.querySync(
      seed,
      { kinds: [10002], authors, limit: authors.length * 2 },
      { maxWait: 2500 },
    );
    return collectNip65InboxRelays(events);
  } catch {
    return [];
  } finally {
    pool.destroy();
  }
}

export interface PublishOptions {
  /** Override the configured write relays (used by NIP-62 targeted vanish
   *  requests and private-content relay lists). Policy filtering still applies. */
  relays?: string[];
}

export type PublishInput = Omit<UnsignedEvent, 'pubkey'> & Partial<Pick<Event, 'id' | 'sig' | 'pubkey'>>;

interface PublishSigner {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEvent & { id: string }): Promise<Event>;
}

export function useNostrPublish() {
  const publish = useCallback(async (event: PublishInput, options?: PublishOptions) => {
    const isPreSigned = typeof event.id === 'string'
      && typeof event.sig === 'string'
      && typeof event.pubkey === 'string';
    let pubkey: string;
    let signed: Event;

    if (isPreSigned) {
      const candidate: Event = {
        kind: event.kind,
        content: event.content,
        created_at: event.created_at,
        tags: event.tags || [],
        pubkey: event.pubkey as string,
        id: event.id as string,
        sig: event.sig as string,
      };
      if (!verifyEvent(candidate)) throw new Error('Cannot publish an event with an invalid signature');
      pubkey = candidate.pubkey;
      signed = candidate;
    } else {
      const signer = (window as unknown as { nostr?: PublishSigner }).nostr;
      if (!signer) {
        throw new Error('No Nostr extension found');
      }
      pubkey = await signer.getPublicKey();
      let tags = event.tags || [];

      // Inject client tag on content-creating events so we can count
      // BCHNostr-specific users (not all #bch posters across the network)
      if (CLIENT_TAG_KINDS.has(event.kind) && !tags.some(t => t[0] === 'client')) {
        tags = [...tags, CLIENT_TAG];
      }

      let unsigned: UnsignedEvent & { id?: string } = { ...event, tags, pubkey };
      // NIP-13: a nonce tag with a committed target difficulty asks the
      // publisher to mine the event hash before signing.
      const nonceTag = readNonceTag(tags);
      if (nonceTag && nonceTag.targetDifficulty !== undefined && nonceTag.targetDifficulty > 0) {
        if (nonceTag.targetDifficulty > MAX_BROWSER_POW_DIFFICULTY) {
          throw new Error(`This client caps browser proof of work at ${MAX_BROWSER_POW_DIFFICULTY} bits.`);
        }
        unsigned = await mineEventPow(unsigned, nonceTag.targetDifficulty);
      }
      const id = unsigned.id ?? getEventHash(unsigned);
      signed = await signer.signEvent({ ...unsigned, id });
    }

    // ── Identity guard ────────────────────────────────────────────
    // The signer (window.nostr) and the active identity (current-user) must
    // agree. A browser extension re-injecting window.nostr could otherwise
    // sign as the personal account while the user believes they're acting as
    // a Business Page — silently posting to the wrong profile. The signer
    // lock (lib/nsecSigner.releaseAppSigner) prevents this, but we fail loudly
    // here too rather than ever publish under an unexpected identity.
    const expected = getCurrentPubkey();
    if (expected && pubkey && expected.toLowerCase() !== pubkey.toLowerCase()) {
      const err = new Error(
        'Your signer does not match the active account. Reload the page and switch to the intended account before posting.',
      ) as Error & { code?: string };
      err.code = 'SIGNER_IDENTITY_MISMATCH';
      throw err;
    }

    // Store locally so it appears in feeds immediately + survives page reload.
    // For replaceable events (kind 0, 3, 10000-19999, 30000-39999), prune
    // stale versions so old kind 3 events don't contaminate follow list queries.
    //
    // For edits ('-edit-of' tag), remove the original from local cache so the
    // feed doesn't show duplicates (original + edit) on the editing user's client.
    // Also remove kind 5 deletion events — they're not displayable content.
    const editOfTag = signed.tags?.find((t: string[]) => t[0] === '-edit-of');
    if (editOfTag?.[1]) {
      localEvents = localEvents.filter(e => e.id !== editOfTag[1]);
    }
    if (signed.kind !== 5 && signed.kind !== 62 && signed.kind !== 31234 && signed.kind !== 1234) {
      localEvents.unshift(signed);
    }
    localEvents = pruneReplaceableEvents(localEvents);
    if (localEvents.length > 50) localEvents.length = 50;
    saveLocalEvents();

    // Publish to relays. No operator relay is injected here: the local
    // client uses the public defaults and the user's configured write list.
    // Contact lists also reach purplepag.es, and mentions/replies/community
    // events reach well-known public relays so other clients see them.
    const customRelays = options?.relays
      ? [...new Set(options.relays.filter((url) => isRelayAllowed(url)))]
      : [];
    const baseRelays = customRelays.length > 0 ? customRelays : getRelays();
    const localOnlyRelays = isLocalOnlyRelayList(baseRelays);
    const CONTACT_PRIORITY_RELAYS = localOnlyRelays ? [] : ['wss://purplepag.es'];
    const REPLY_PROPAGATION_RELAYS = localOnlyRelays
      ? []
      : [
          'wss://nos.lol',
          'wss://relay.primal.net',
          'wss://relay.nostr.net',
        ];
    const isReply = signed.kind === 1 && signed.tags?.some((t: string[]) => t[0] === 'e');
    const mentionsOthers =
      signed.kind === 1 &&
      signed.tags?.some((t: string[]) => t[0] === 'p' && typeof t[1] === 'string');
    // NIP-09 says deletion requests should be broadcast to other relays that
    // may have the target. NIP-41 draft kind 1010 edits use an e tag that
    // receiving clients query, so they also need wide relay reach. Local-only
    // configurations never add hardcoded public relays.
    const needsWideReach = isReply || mentionsOthers || signed.kind === 5 || signed.kind === 1010;
    const COMMUNITY_PROPAGATION_RELAYS = localOnlyRelays
      ? []
      : [
          'wss://nos.lol',
          'wss://relay.primal.net',
          'wss://relay.nostr.net',
        ];
    const isCommunityEvent = signed.kind === 1111 || signed.kind === 34550 || signed.kind === 4550;
    const recipientInboxRelays = signed.kind === 24
      ? await fetchRecipientInboxRelays(
          (signed.tags || [])
            .filter((tag: string[]) => tag[0] === 'p' && typeof tag[1] === 'string')
            .map((tag: string[]) => tag[1]),
          baseRelays,
        )
      : [];
    const relays = customRelays.length > 0
      ? [...new Set([...customRelays, ...recipientInboxRelays])]
      : (event.kind === 3 || event.kind === 0 || event.kind === 10011)
        ? [...new Set([...CONTACT_PRIORITY_RELAYS, ...baseRelays])]
        : signed.kind === 24
          ? [...new Set([...baseRelays, ...recipientInboxRelays])]
          : needsWideReach
            ? [...new Set([...REPLY_PROPAGATION_RELAYS, ...baseRelays])]
            : isCommunityEvent
              ? [...new Set([...COMMUNITY_PROPAGATION_RELAYS, ...baseRelays])]
              : baseRelays;

    // Each relay resolves to a result describing whether it ACCEPTED the
    // event. Previously any relay response (or even a rejection / timeout)
    // was treated as success, so posts that every relay rejected still
    // appeared in the author's own feed (from the local cache) while being
    // invisible to everyone else — "my note link doesn't show up".
    type PublishResult = { url: string; accepted: boolean; reason?: string };

    const promises = relays.map(url => {
      return new Promise<PublishResult>((resolve) => {
        try {
          console.log('[NOSTR] Connecting:', url);

          const ws = new WebSocket(url);
          let finished = false;
          let authInFlight: Promise<boolean> | null = null;
          let authDone = false;
          let authOk = false;
          let authRequired = false;

          const resendAfterAuth = () => {
            if (finished || !authRequired || !authDone || !authOk) return;
            authRequired = false;
            authOk = false;
            sendEvent();
          };

          const done = (accepted: boolean, reason?: string) => {
            if (finished) return;
            finished = true;
            try {
              ws.close();
            } catch {}
            resolve({ url, accepted, reason });
          };

          const sendEvent = () => {
            try {
              ws.send(JSON.stringify(['EVENT', signed]));
              console.log('[NOSTR] Sent event:', url);
            } catch (err) {
              console.error('[NOSTR] Send failed:', url, err);
              done(false, 'send failed');
            }
          };

          ws.onopen = () => {
            console.log('[NOSTR] Connected:', url);
            sendEvent();
          };

          ws.onmessage = (event) => {
            console.log('[NOSTR] Relay response:', url, event.data);

            try {
              const msg = JSON.parse(event.data);

              // NIP-42: answer a challenge, then resend an auth-required EVENT once.
              if (Array.isArray(msg) && msg[0] === 'AUTH' && typeof msg[1] === 'string') {
                const challenge = msg[1];
                authDone = false;
                authOk = false;
                authInFlight = (authInFlight ?? Promise.resolve(false))
                  .then(() => answerRelayAuth(ws, url, challenge))
                  .then((ok) => {
                    authDone = true;
                    authOk = ok;
                    resendAfterAuth();
                    return ok;
                  });
                return;
              }

              // NIP-01 OK response: ["OK", <id>, <accepted:boolean>, <message>]
              if (Array.isArray(msg) && msg[0] === 'OK' && msg[1] === signed.id) {
                const accepted = msg[2] === true;
                if (accepted) {
                  console.log('[NOSTR] Accepted by relay:', url);
                  done(true);
                  return;
                }
                const reason = typeof msg[3] === 'string' ? msg[3] : '';
                console.warn('[NOSTR] REJECTED by relay:', url, reason);
                if (/auth-required|restricted/i.test(reason)) {
                  authRequired = true;
                  resendAfterAuth();
                  return;
                }
                done(false, reason || undefined);
                return;
              }

              // Some relays send NOTICE (informational — not an accept/reject
              // for our specific event). Keep waiting for the OK.
              if (Array.isArray(msg) && msg[0] === 'NOTICE') {
                console.log('[NOSTR] Notice:', url, msg[1]);
                return;
              }
            } catch {}
          };

          ws.onerror = (err) => {
            console.error('[NOSTR] WebSocket failed:', url, err);
            done(false, 'connection error');
          };

          ws.onclose = (ev) => {
            console.log('[NOSTR] Closed:', url, ev.code, ev.reason);
            // If closed before we got an OK, treat as not accepted.
            done(false, 'closed before ack');
          };

          // Safety timeout — no OK received in time.
          setTimeout(() => {
            console.warn('[NOSTR] Timeout:', url);
            done(false, 'timeout');
          }, 10000);

        } catch (err) {
          console.error('[NOSTR] Exception:', url, err);
          resolve({ url, accepted: false, reason: 'exception' });
        }
      });
    });

    const settled = await Promise.allSettled(promises);
    const results: PublishResult[] = settled.map(s =>
      s.status === 'fulfilled' ? s.value : { url: '?', accepted: false, reason: 'rejected' }
    );
    const acceptedCount = results.filter(r => r.accepted).length;

    if (acceptedCount === 0) {
      // No relay accepted the event. It only exists in the local cache, so
      // nobody else can see it. Surface this so the caller can warn/retry
      // instead of silently pretending the post succeeded.
      const reasons = [...new Set(results.map(r => r.reason).filter(Boolean))].join('; ');
      console.error('[NOSTR] Publish FAILED — no relay accepted the event.', reasons);
      const err = new Error(
        `Your post couldn't be saved to any relay${reasons ? ` (${reasons})` : ''}. Please try again.`
      ) as Error & { code?: string };
      err.code = 'NO_RELAY_ACCEPTED';
      throw err;
    }

    console.log(`[NOSTR] Published — accepted by ${acceptedCount}/${results.length} relays.`);
    return signed;
  }, []);

  return { publish };
}

interface StoredRelayEntry {
  url?: unknown;
  read?: boolean;
  write?: boolean;
}

function configuredRelays(): string[] {
  try {
    const cfg = JSON.parse(localStorage.getItem('nostr:app-config') || '{}') as {
      relayMetadata?: { relays?: StoredRelayEntry[] };
    };
    const relays = cfg?.relayMetadata?.relays;
    if (Array.isArray(relays) && relays.length > 0) {
      return [...new Set(
        relays
          .filter((r): r is StoredRelayEntry => typeof r === 'object' && r !== null)
          .map((r) => (typeof r.url === 'string' ? r.url : ''))
          .filter((url): url is string => url.length > 0 && isRelayAllowed(url)),
      )];
    }
  } catch {
    /* fall back to defaults */
  }
  return [...new Set(DEFAULT_RELAYS)];
}

export function getRelays(): string[] {
  try {
    const cfg = JSON.parse(localStorage.getItem('nostr:app-config') || '{}') as {
      relayMetadata?: { relays?: (StoredRelayEntry & { write?: boolean })[] };
    };
    const relays = cfg?.relayMetadata?.relays;
    if (Array.isArray(relays) && relays.length > 0) {
      return [...new Set(
        relays
          .filter((r): r is StoredRelayEntry & { write?: boolean } => typeof r === 'object' && r !== null && r.write !== false)
          .map((r) => (typeof r.url === 'string' ? r.url : ''))
          .filter((url): url is string => url.length > 0 && isRelayAllowed(url)),
      )];
    }
  } catch {
    /* fall back to defaults */
  }
  return configuredRelays();
}

export function getReadRelays(): string[] {
  try {
    const cfg = JSON.parse(localStorage.getItem('nostr:app-config') || '{}') as {
      relayMetadata?: { relays?: (StoredRelayEntry & { read?: boolean })[] };
    };
    const relays = cfg?.relayMetadata?.relays;
    if (Array.isArray(relays) && relays.length > 0) {
      return [...new Set(
        relays
          .filter((r): r is StoredRelayEntry & { read?: boolean } => typeof r === 'object' && r !== null && r.read !== false)
          .map((r) => (typeof r.url === 'string' ? r.url : ''))
          .filter((url): url is string => url.length > 0 && isRelayAllowed(url)),
      )];
    }
  } catch {
    /* fall back to defaults */
  }
  return configuredRelays();
}

/**
 * The logged-in user's pubkey, read synchronously from localStorage.
 *
 * CRITICAL: use this instead of `window.nostr.getPublicKey()` whenever you
 * only need to know WHO the current user is (e.g. to build a query filter).
 * `getPublicKey()` is a signer call — on NIP-07 extensions it's rate-limited
 * and on remote signers (NIP-46 bunkers) it's a network round-trip. Calling
 * it from a hook that mounts once per feed item (as useBookmarks did) fires a
 * storm of signer calls that can lock up the extension / bunker and stall
 * login and content loading for the whole app.
 *
 * The pubkey is written to localStorage at login and is authoritative, so
 * there is never a reason to ask the signer for it just to read it.
 */
export function getCurrentPubkey(): string | null {
  try {
    return localStorage.getItem('bchnostr:current-user');
  } catch {
    return null;
  }
}

