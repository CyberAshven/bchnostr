/* BCHNostr — Service worker (Web Push + offline app shell).
 *
 * This single service worker, registered at scope "/", does two jobs:
 *
 *   1. Web Push — receives push events from the VAPID push service even when
 *      no tab is open, renders a notification, and focuses/opens the right
 *      page when the user taps it.
 *
 *   2. Offline caching — serves a cached app shell so the installed PWA opens
 *      offline, and caches content-hashed static assets for instant repeat
 *      loads. Dynamic data (Nostr relays over WebSocket, /api/* calls) is
 *      NEVER cached — it always goes to the network.
 *
 * A page can only have ONE service worker per scope, so caching lives here
 * alongside push rather than in a second worker that would fight for control.
 */

// Bump this whenever the caching logic changes to force a clean cache swap.
const CACHE_VERSION = 'bchnostr-v2';
const APP_SHELL_URL = '/index.html';

// The minimal set of URLs that let the app boot offline. Hashed JS/CSS are
// cached opportunistically at runtime (their names change on every deploy),
// so we only need to pre-cache the shell and a couple of static essentials.
const PRECACHE_URLS = [
  '/',
  APP_SHELL_URL,
  '/manifest.webmanifest',
  '/icons/icon-512x512.png',
];

// ── Install: pre-cache the app shell ─────────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => {
        // A failed precache must not block activation — runtime caching
        // will fill the gaps on first navigation.
      })
      .finally(() => self.skipWaiting())
  );
});

// ── Activate: drop stale caches and take control ─────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('bchnostr-') && key !== CACHE_VERSION)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// ── Fetch: offline-capable routing ───────────────────────────────
//
// Strategy:
//   • Navigations (HTML)        → network-first, fall back to cached shell.
//   • Same-origin static assets → cache-first (content-hashed, immutable).
//   • Everything else           → straight to network (no caching).
self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only ever touch GET. POST/PUT (push subscribe, uploads, etc.) pass through.
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Only handle our own origin. Cross-origin (relays via fetch, CDNs, images
  // on other hosts) is left to the browser's default handling.
  if (url.origin !== self.location.origin) return;

  // Never cache API calls — push setup/subscribe and any future endpoints
  // must always hit the network so we never serve stale server state.
  if (url.pathname.startsWith('/api/')) return;

  // ── Navigations → network-first with offline shell fallback ────
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Keep the latest shell warm for the next offline launch.
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(APP_SHELL_URL, copy)).catch(() => {});
          return response;
        })
        .catch(async () => {
          const cached =
            (await caches.match(request)) ||
            (await caches.match(APP_SHELL_URL)) ||
            (await caches.match('/'));
          return cached || Response.error();
        })
    );
    return;
  }

  // ── Static same-origin assets → cache-first ────────────────────
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          // Only cache successful, basic (same-origin) responses.
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => cached || Response.error());
    })
  );
});

// ── Web Push ─────────────────────────────────────────────────────
//
// The push payload is expected to be JSON, e.g.
//   { "title": "New reply", "body": "…", "url": "/note/abc", "tag": "reply:abc" }
// Plain-text payloads are also handled as the notification body.
self.addEventListener('push', (event) => {
  let data = {};

  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      try {
        data = { body: event.data.text() };
      } catch {
        data = {};
      }
    }
  }

  const title = data.title || 'BCHNostr';
  const options = {
    body: data.body || '',
    icon: data.icon || '/icons/icon-512x512.png',
    badge: data.badge || '/icons/icon-512x512.png',
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    timestamp: Date.now(),
    data: { url: typeof data.url === 'string' ? data.url : '/notifications' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const target = (event.notification.data && event.notification.data.url) || '/notifications';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            if ('navigate' in client) {
              return client.focus().then((c) => c.navigate(target));
            }
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(target);
        }
        return undefined;
      })
      .catch(() => undefined)
  );
});
