// ── Per-note Open Graph prerender ────────────────────────────────
//
// BCHNostr is a client-side SPA, so a plain /note/<id> link served to a
// social-media crawler only exposes the site-wide OG tags (title +
// generic description). Shared Cash Clips therefore previewed as text
// with no video/thumbnail.
//
// This function intercepts /note/<id> (Cash Clips share via this route).
// For CRAWLERS it
// fetches the referenced event from relays and returns a small HTML doc
// with rich per-note Open Graph + Twitter tags — including og:video and
// og:image for video clips, so the preview shows the actual clip.
//
// For REAL browsers it transparently passes through to the normal SPA
// (the built index.html fetched from this same site), so the app loads
// exactly as before. Detecting bots by User-Agent means humans never see
// a different page and the hashed JS bundle name never needs to be known
// here.

const FALLBACK_ORIGIN = 'https://bchnostr.com';

/** Resolve this deploy's own origin (works on prod, previews, and branch deploys). */
function siteOrigin(url) {
  return (
    process.env.URL ||
    process.env.DEPLOY_PRIME_URL ||
    (url && url.origin) ||
    FALLBACK_ORIGIN
  );
}

const RELAYS = [
  'wss://relay.bchnostr.com',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.net',
  'wss://relay.nostr.band',
  'wss://purplepag.es',
];

const RELAY_TIMEOUT_MS = 6000;
const HEX64 = /^[0-9a-f]{64}$/i;

// Social / link-preview crawlers we want to serve OG HTML to. Anything
// not matched here is treated as a real browser and passed through.
const CRAWLER_RE = new RegExp(
  [
    'facebookexternalhit', 'facebot', 'twitterbot', 'slackbot', 'slack-imgproxy',
    'telegrambot', 'whatsapp', 'discordbot', 'linkedinbot', 'pinterest',
    'redditbot', 'skypeuripreview', 'vkshare', 'embedly', 'quora link preview',
    'nuzzel', 'bitlybot', 'flipboard', 'tumblr', 'bingbot', 'googlebot',
    'google-inspectiontool', 'applebot', 'yandex', 'mastodon', 'nostr',
    'iframely', 'opengraph', 'metainspector', 'preview',
  ].join('|'),
  'i',
);

// ── Relay fetch (best-effort, never throws) ──────────────────────
function queryRelay(url, filter) {
  return new Promise(resolve => {
    let ws;
    const events = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* noop */ }
      resolve(events);
    };
    const timer = setTimeout(finish, RELAY_TIMEOUT_MS);
    try { ws = new WebSocket(url); } catch { finish(); return; }
    const subId = 'og_' + Math.random().toString(36).slice(2, 10);
    ws.onopen = () => { try { ws.send(JSON.stringify(['REQ', subId, filter])); } catch { finish(); } };
    ws.onmessage = msg => {
      try {
        const data = JSON.parse(typeof msg.data === 'string' ? msg.data : String(msg.data));
        if (data[0] === 'EVENT' && data[1] === subId && data[2]) {
          events.push(data[2]);
          finish(); // we only need one match for an ids filter
        } else if (data[0] === 'EOSE' && data[1] === subId) {
          finish();
        }
      } catch { /* ignore malformed frame */ }
    };
    ws.onerror = finish;
    ws.onclose = finish;
  });
}

async function fetchEvent(id) {
  if (typeof WebSocket === 'undefined') return null;
  const results = await Promise.all(RELAYS.map(u => queryRelay(u, { ids: [id], limit: 1 })));
  for (const list of results) {
    for (const ev of list) {
      if (ev?.id === id) return ev;
    }
  }
  return null;
}

// ── Media extraction ─────────────────────────────────────────────
function ensureVideoExt(url) {
  try {
    const u = new URL(url);
    if (/\.(mp4|webm|mov|m3u8|m4v)(\?.*)?$/i.test(u.pathname)) return url;
    if (/^\/[a-f0-9]{64}$/i.test(u.pathname)) { u.pathname += '.mp4'; return u.toString(); }
    return url;
  } catch { return url; }
}

function divineThumb(url) {
  try {
    const u = new URL(url);
    if (!u.hostname.endsWith('divine.video')) return null;
    const hash = (u.pathname.split('/').pop() || '').replace(/\.\w+$/, '');
    return HEX64.test(hash) ? `https://media.divine.video/${hash}.jpg` : null;
  } catch { return null; }
}

/** Pull the best video URL, image/thumbnail, and a clean title out of an event. */
function extractMedia(ev) {
  let videoUrl = '';
  let imageUrl = '';
  let mime = '';

  for (const tag of ev.tags || []) {
    if (tag[0] !== 'imeta') continue;
    let url = '', m = '', image = '';
    for (const v of tag) {
      if (typeof v !== 'string') continue;
      if (v.startsWith('url ')) url = v.slice(4).trim();
      else if (v.startsWith('m ')) m = v.slice(2).trim();
      else if (v.startsWith('image ')) image = v.slice(6).trim();
    }
    if (!url) continue;
    if (m.startsWith('video/') || /\.(mp4|webm|mov|m3u8)(\?.*)?$/i.test(url)) {
      if (!videoUrl) { videoUrl = url; mime = m; if (image) imageUrl = image; }
    } else if (m.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp|avif)(\?.*)?$/i.test(url)) {
      if (!imageUrl) imageUrl = url;
    }
  }

  // Fallback: scan content for a media URL
  if (!videoUrl) {
    const vm = (ev.content || '').match(/https?:\/\/\S+\.(mp4|webm|mov|m3u8)(\?\S*)?/i);
    if (vm) videoUrl = vm[0];
  }
  if (!imageUrl) {
    const im = (ev.content || '').match(/https?:\/\/\S+\.(jpg|jpeg|png|gif|webp|avif)(\?\S*)?/i);
    if (im) imageUrl = im[0];
  }
  // Thumbnail for divine.video-hosted clips
  if (videoUrl && !imageUrl) {
    const t = divineThumb(videoUrl);
    if (t) imageUrl = t;
  }
  if (videoUrl) videoUrl = ensureVideoExt(videoUrl);

  return { videoUrl, imageUrl, mime: mime || (videoUrl ? 'video/mp4' : '') };
}

function firstLine(text, max = 200) {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Only allow http(s) media URLs into meta tags (defense against injection
// via crafted event data).
function safeUrl(u) {
  try {
    const parsed = new URL(u);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.toString() : '';
  } catch { return ''; }
}

function buildHtml(id, ev, origin) {
  const canonical = `${origin}/note/${id}`;
  const media = ev ? extractMedia(ev) : { videoUrl: '', imageUrl: '', mime: '' };
  const video = safeUrl(media.videoUrl);
  const image = safeUrl(media.imageUrl);
  const desc = firstLine(ev?.content) || 'A post on BCHNostr — freedom to connect, power to reward.';
  const title = video ? 'Cash Clip on BCHNostr' : 'BCHNostr';

  const tags = [
    `<meta property="og:type" content="${video ? 'video.other' : 'article'}">`,
    `<meta property="og:site_name" content="BCHNostr">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${esc(canonical)}">`,
  ];

  if (video) {
    tags.push(
      `<meta property="og:video" content="${esc(video)}">`,
      `<meta property="og:video:secure_url" content="${esc(video)}">`,
      `<meta property="og:video:type" content="${esc(media.mime || 'video/mp4')}">`,
      `<meta property="og:video:width" content="720">`,
      `<meta property="og:video:height" content="1280">`,
      `<meta name="twitter:card" content="player">`,
      `<meta name="twitter:player" content="${esc(canonical)}">`,
      `<meta name="twitter:player:width" content="720">`,
      `<meta name="twitter:player:height" content="1280">`,
      `<meta name="twitter:player:stream" content="${esc(video)}">`,
    );
  } else {
    tags.push(`<meta name="twitter:card" content="summary_large_image">`);
  }

  if (image) {
    tags.push(
      `<meta property="og:image" content="${esc(image)}">`,
      `<meta name="twitter:image" content="${esc(image)}">`,
    );
  }
  tags.push(
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(desc)}">`,
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
${tags.join('\n')}
<link rel="canonical" href="${esc(canonical)}">
</head>
<body>
<p>${esc(desc)}</p>
<p><a href="${esc(canonical)}">View this post on BCHNostr</a></p>
</body>
</html>`;
}

// ── Handler ──────────────────────────────────────────────────────
export default async function handler(request) {
  const url = new URL(request.url);
  const origin = siteOrigin(url);
  const ua = request.headers.get('user-agent') || '';
  const isCrawler = CRAWLER_RE.test(ua);

  // Extract the note id from /note/<id>
  const m = url.pathname.match(/\/note\/([^/?#]+)/i);
  const id = m ? decodeURIComponent(m[1]) : '';

  // Only serve rich OG HTML to crawlers for a valid hex id. Everyone else
  // (real browsers, or unrecognised ids) gets the normal SPA.
  if (!isCrawler || !HEX64.test(id)) {
    const passthrough = await fetch(`${origin}/index.html`, {
      headers: { 'user-agent': ua },
    }).catch(() => null);
    if (passthrough && passthrough.ok) {
      const body = await passthrough.text();
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      });
    }
    // If the origin fetch fails, fall back to a minimal redirect so the
    // user still reaches the app rather than seeing an error.
    return Response.redirect(`${origin}/`, 302);
  }

  let ev = null;
  try { ev = await fetchEvent(id); } catch { ev = null; }

  return new Response(buildHtml(id, ev, origin), {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Cache successful previews briefly at the edge / on the crawler.
      'cache-control': ev ? 'public, max-age=600' : 'public, max-age=60',
    },
  });
}

export const config = {
  path: '/note/:id',
};
