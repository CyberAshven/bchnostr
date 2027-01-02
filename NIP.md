# BCHNostr — Custom Event Kinds & Conventions

BCHNostr is a Nostr client with Bitcoin Cash payments built in. Wherever
possible it reuses existing NIPs. This document records the places where the
app defines its own kinds, or layers app-specific semantics on top of a
standard kind.

## Reused standard kinds

| Kind | NIP | Used for |
| --- | --- | --- |
| 0 | NIP-01 | Profile metadata |
| 1 | NIP-01 | Notes / feed posts |
| 3 | NIP-02 | Contact (follow) lists |
| 4 | NIP-04 | Legacy encrypted DMs |
| 6 / 16 | NIP-18 | Reposts |
| 7 | NIP-25 | Reactions |
| 8 / 30009 | NIP-58 | Badge awards / badge definitions |
| 14 | NIP-17 | Private DMs (also used for P2P trade chat) |
| 1063 | NIP-94 | File metadata |
| 11 | NIP-7D | Forum threads |
| 1111 | NIP-22 | Comments (communities, forums, git roots, videos, podcasts, external ids) |
| 818 | NIP-54 | Wiki merge requests |
| 1617 / 1618 / 1619 / 1621 | NIP-34 | Git patches / pull requests / PR updates / issues |
| 1630–1633 | NIP-34 | Git issue/patch/PR statuses (open, applied/merged/resolved, closed, draft) |
| 30617 / 30618 | NIP-34 | Git repository announcement / repository state |
| 10317 | NIP-34 | User grasp list |
| 30818 / 30819 | NIP-54 | Wiki articles / redirects |
| 31992 / 10992 | NIP-CD | Slash command definitions / installed command list |
| 9 | NIP-C7 | Live chat messages (current standard) |
| 1311 | NIP-53 | Legacy live chat messages (still read) |
| 1808 | — | Music tracks (used for BCH Radio tracks) |
| 1985 | NIP-32 | Labels (used for campaign ratings) |
| 4550 | NIP-72 | Community post approvals |
| 5 | NIP-09 | Event deletion |
| 9735 | NIP-57 | Zap receipts (also used for BCH pledges/subscriptions) |
| 9 / 9000-9010 / 9021 / 9022 | NIP-29 | Relay group chat, moderation, join and leave |
| 15128 / 35128 | NIP-5A | Root / named static website manifests |
| 5128 | NIP-5A | Manifest snapshots |
| 10000 | NIP-51 | Mute list |
| 10002 | NIP-65 | Relay list metadata |
| 10003 | NIP-51 | Bookmarks |
| 10009 | NIP-51 | Simple relay groups list (NIP-29) |
| 10166 | NIP-66 | Relay monitor announcements |
| 10312 | NIP-53 | Room presence + raised hand (BCH Rooms) |
| 30005 | NIP-51 | Video playlists (curation set, see BCH Video) |
| 30023 | NIP-23 | Long-form articles (blog) |
| 30078 | NIP-78 | Arbitrary app data (see below) |
| 30166 | NIP-66 | Relay liveness discovery reports |
| 30311 | NIP-53 | Live streaming events |
| 30312 | NIP-53 | Meeting space (BCH Rooms) |
| 34235 | NIP-71 | Addressable video events (see BCH Video) |
| 34550 | NIP-72 | Community definitions |
| 39701 | NIP-B0 | Web bookmarks |

## CashAccount v2 Nostr identities

WizardConnect wallets may advertise `nostr_cashaccount` alongside `nostr_wallet_key` and `nostr_nip06`. The extension carries the CashAccounts v2 `network`, `category`, `rotation` and `pubkey`. Before login or restore, BCHNostr verifies the current active binding through a trusted CashAccounts v2 resolver (`VITE_CASHACCOUNT_RESOLVER_URL`, the login panel resolver field, or `bchnostr:cashaccount-resolver-url`). The CashAccount identity is anchored by its Identity NFT category; the Nostr key can rotate. A same-owner rotation (same CashCode spend key) copies eligible local BCHNostr data to the new pubkey while excluding MLS/Marmot state, NIP-4E keys, business nsecs and DM state. A transfer copies nothing. Old Nostr events, followers, tips and DMs remain under the old key. See [docs/wizardconnect-nip06.md](docs/wizardconnect-nip06.md).

## The `client` tag and the community feed

Every content event a user authors from BCHNostr carries a NIP-89 `client` tag:

```
["client", "BCHNostr", "31990:df5bcaba…:bchstr24-1", "wss://relay.bchnostr.com"]
```

The `client` tag identifies the app for NIP-89 discovery, but it is **not a
reliable query key**: relays only index **single-letter** tags for `#`-filtering
(NIP-01), so a `#client` filter returns little to nothing on most relays. It is
therefore only used by the raw-WebSocket user-counter against the app's own
relay, never as the community-feed signal.

For feed membership, every original post the composer publishes instead carries
a single-letter, relay-indexable **`["t", "bchnostr"]`** tag. **BCHNostr is
about more than Bitcoin Cash**, so the main community feed does not require a BCH
*topic* hashtag — it is built from the union of:

- `{ kinds: [1, 20, 64, 1068, 1222, 1244, 1337, 9802], "#t": ["bchnostr"] }` —
  everything posted *from* BCHNostr, regardless of topic (the primary
  community signal);
- `{ kinds: [1, 20, 64, 1068, 1222, 1244, 1337, 9802], "#t": ["bch"|"bitcoincash"|"cashtokens"] }` —
  BCH-tagged posts from *any* Nostr client, so the wider BCH conversation
  still surfaces even when it originates outside BCHNostr;
- the logged-in user's own recent posts, so they never disappear.

Consequently the composer **no longer stamps `#bch` / `#bitcoincash` on every
post** — original posts get the lightweight `#bchnostr` community tag instead,
which does the discovery work. Authors who genuinely want the BCH topic tags
simply type `#bch` / `#bitcoincash` and they are preserved verbatim.

Because the `#bchnostr` query pulls in *all* BCHNostr kind-1 activity, the feed
filters out utility kind-1 events that belong to their own surfaces — chess
(`#t bchnostr-chess`), poker (`#t bchnostr-poker`), wordle
(`#t bchnostr-wordle`), and in-app feedback (`#t bchnostr-feedback`) — along
with replies and NIP-22 comments.

## Application data on kind 30078 (NIP-78)

Most BCHNostr features store state as **NIP-78 application-specific data**
(kind `30078`, addressable). Each feature is distinguished by its `d` tag and a
single-letter `t` tag so relays can index and filter it:

| Feature | `d` tag | `t` tag |
| --- | --- | --- |
| Post boosts | per-post | `bch-boost` |
| Poll boosts | per-poll | `bch-poll-boost` |
| Clip boosts | per-clip | `bch-clip-boost` |
| Creator goal boosts | `bchnostr/goal-boost/<creator-pubkey>` | `bch-goal-boost` |
| Featured marketplace listing | per-listing | `bch-marketplace-featured` |
| Sponsored business ad | `bchnostr/business-ad/<business-pubkey>` | `bch-business-ad` |
| Crowdfund campaign | per-campaign | `bch-crowdfund` |
| Campaign update | per-update | `bch-campaign-update` |
| Campaign confirmation | per-campaign | `bch-campaign-confirmed` |
| Featured campaign | per-campaign | `bch-featured-campaign` |
| Creator membership tier | `bchnostr/membership` | `bch-membership` |
| Creator goal | `bchnostr/creator-goal` | `bch-creator-goal` |
| Completed goal (archive) | `bchnostr/creator-goal-archive/<goal-created>` | `bch-creator-goal-archive` |
| Faucet claim | `bchnostr/faucet-claim` | `bch-faucet` |
| Loyalty claim | `bchnostr/loyalty-claim-v2` | `bch-loyalty` |
| Referral attribution | `bchnostr/referral` | — |
| Radio station | per-station | `bch-radio-station` |
| Radio playlist | per-playlist | `bch-radio-playlist` |
| Radio promo | per-promo | `bch-radio-promo` |
| Podcast show | `bchnostr/podcast` | `bch-podcast` |
| Podcast follow list | `bchnostr/podcast-follows` | `bch-podcast-follow` |
| Podcast promotion | `bchnostr/podcast-boost/<pubkey>[/<episode-slug>]` | `bch-podcast-boost` |
| Video promotion | `bchnostr/video-boost/<video-pubkey>/<video-d\|channel>` | `bch-video-boost` |
| Creator channel verification | `bchnostr/creator-verify/<platform>/<channel>` | `bch-creator-verify` |
| Community membership | per-community | — |
| Paid NIP-05 claim | `bchnostr/nip05/<name>` | `bch-nip05` |
| NIP-05 verification grant | `bchnostr/nip05-override/<name>` | — |

Because kind 30078 is addressable and user-owned, **all queries for these
events filter by `authors`**. A `d` tag on its own is not a trust boundary —
anyone can publish an event with any `d` tag.

Paytaca legacy MLS compatibility also uses kind `30078`: inner kinds
`30117` (application), `30118` (commit) and `30119` (welcome) inside
`{ name, data: { mlsKind, mlsMessage } }` with unique `d = paytaca:mls-msg:...`
tags and member `p` tags. Key packages are written both at
`d = paytaca:mls-key-package` (`data.mlsMessage`, OPTN form) and
`d = paytaca:mls-kp` (`data.mlsKeyPackage`, Paytaca form), each with a self `p`
tag; both spellings are read. Groups with Paytaca members receive raw UTF-8
application plaintext (OPTN falls back to it), while native groups carry the
JSON kind 9 payload. This is best effort only. NIP-78 was updated on
2026-09-03 to say 30078 is not a generic interchange format and that relays
SHOULD require NIP-42 AUTH and serve these events only to the author. Native
chat and MLS use dedicated kinds (`14`/`1059`, `443`/`30443`, `444`, `445`,
`10050` for the NIP-17 DM relay list and `10051` for MLS key package relays)
and never depend on kind `30078`.

### Creator goal pledges

A pledge toward a creator goal is a kind `9735` receipt tagged
`["t", "bch-goal-pledge"]`, plus:

- `["p", <creator-pubkey>]` — the goal owner,
- `["e", <goal-event-id>]` — the goal event version at pledge time,
- `["goal_created", <unix-seconds>]` — the goal's **stable campaign id**,
  copied from the `createdAt` field inside the goal's kind 30078 content,
- `["amount", <sats>]`, `["txid", <bch-txid>]`.

The `goal_created` tag exists because a creator goal is a *replaceable*
addressable event (fixed `d` tag `bchnostr/creator-goal`): editing or
re-saving it mints a new event id, which would orphan every earlier pledge
if progress were summed by `e` tag alone. `createdAt` is preserved across
goal edits and only changes when a genuinely new goal starts, so progress is
summed by matching `goal_created` (with a legacy fallback to the `e` tag for
pledges published before this tag existed). See `useGoalPledges`.

### Completed goal archive

The active creator goal (`d = bchnostr/creator-goal`) is *replaceable*, so
starting a new goal permanently overwrites the previous one. To preserve a
creator's funding history, marking a goal complete also snapshots it into a
separate addressable event with a **unique `d` tag** derived from the goal's
stable campaign id: `bchnostr/creator-goal-archive/<goal_created>`, tagged
`["t", "bch-creator-goal-archive"]`. Because each finished campaign maps to a
distinct `d` tag, archives accumulate rather than replace one another, forming
the "Past Goals" list on the creator's support page.

The archive event's content is the same `CreatorGoalData` JSON as the active
goal (with `active: false` and `completedAt` set). It also carries a
`["goal_created", <unix-seconds>]` tag so pledge totals resolve exactly as they
do for the active goal (pledges are queried by `#p` + `bch-goal-pledge` and
scoped by `goal_created`, independent of the goal event id). Archive queries
filter by `authors` + `t = bch-creator-goal-archive` and dedupe by `d` tag,
keeping the newest snapshot per campaign. See `useCreatorGoalArchive`.

Completion is normally an explicit owner action (a celebratory reminder banner
appears once a goal is reached). Owners may opt in to **auto-complete**
(`localStorage` key `bchnostr:goal-auto-complete`), which fires the same
archive + finish flow automatically once the goal holds ≥100% — but only in the
owner's own session (publishing needs their signer) and after a short settle
delay so a transient BCH-price blip past 100% doesn't trigger it. The flow is
idempotent (guards on `completedAt`), so duplicate triggers are harmless.

### Campaign Q&A / comments

Each creator goal has a public discussion thread so supporters can ask
questions in one place. These are standard **NIP-22 kind `1111`** comments,
scoped to a **stable per-campaign coordinate** rather than the goal event id:

```
A / a = 30078:<creator-pubkey>:bchnostr/creator-goal/<goal_created>
K / k = 30078   (root scope kind; parent kind is 1111 for replies)
P / p = <creator-pubkey> (root) / parent author (replies)
```

The `<goal_created>` segment is the goal's stable campaign id (the same value
used by pledges). Scoping to this **virtual coordinate** — no event is ever
published under that exact `d` tag — keeps the thread continuous across the
campaign's lifecycle: the active goal (fixed `d = bchnostr/creator-goal`) and
its archived snapshot (`bchnostr/creator-goal-archive/<goal_created>`) both
render the **same** thread. Top-level comments use the coordinate as both root
(`A`) and parent (`a`); replies point their lowercase `e`/`k`/`p` at the parent
comment. Queried by `#a` for kind `1111` across all relays. Comments from the
campaign owner are badged "Creator". See `CampaignComments`.

## Community posts and comments (NIP-72 / NIP-22)

Communities are NIP-72 (kind `34550` definitions, kind `4550` approvals). Both
top-level posts **and comments** inside a community are kind `1111` (NIP-22),
and **every one carries the community reference**:

- `A` / `a` = the community coordinate `34550:<creator-pubkey>:<d-tag>`
- `P` / `p`, `K` / `k` = NIP-22 root-scope tags (community definition kind)

A **top-level** community post has no `e` tag. A **comment** additionally has
an `e` tag with a `reply` (and optionally `root`) marker pointing at the parent,
plus a `p` tag for the parent author (so the author is notified). Nested
comments inherit the community `A`/`a` tag of the comment they answer, keeping
whole threads community-scoped.

Consequences:

- The community feed queries `#A`/`#a` for kind `1111` and shows only the
  top-level posts (events **without** a reply/root `e` tag); comments are
  filtered out of the flat list but still counted on each post.
- Reply/comment counts (`PostCard`) and thread views (`NotePage`) query both
  kind `1` and kind `1111` so community comments are never invisible.
- A comment's `A`/`a` tag is **not** a trust boundary — it only scopes the
  comment. Moderation (kind `4550` / kind `7687`) is the real boundary.

## Paid verification (NIP-05)

The BCHNostr verified badge comes from the authoritative directory, not from a
self-asserted profile field. This fork copy does not show a paid claim form in
Settings; the client reads the directory and live grants:

1. An operator or the original BCHNostr backend adds `<name>@bchnostr.com` to
   the directory or issues a signed grant.
2. Claim receipts remain kind `30078` events with `t=bch-nip05`; a receipt can
   carry a `['fee', txid, sats, address]` tag so payment can be audited
   on-chain.
3. **An automated backend confirms the payment on-chain and issues a grant** —
   no operator action, no redeploy. See below.
4. `src/lib/nip05verify.ts` grants the badge **only** when the directory (static
   file + live grants) maps the claimed name to that exact pubkey.

### How the directory is served

The directory has two layers, merged by the client:

- **`/.well-known/nostr.json`** — served as a **static file** (see
  `public/_redirects`). It holds the full authoritative list, regenerated by the
  recovery panel in Settings. Serving it statically is crash-proof: a previous
  function-based version 502'd at module load and took every badge offline, so
  the request path is now dependency-free.
- **Verification grant events** (kind `30078`, d-tag
  `bchnostr/nip05-override/<name>`, `p` = granted pubkey) read live from the
  relays by `src/lib/nip05verify.ts`. Each is **signature-verified locally** and
  accepted only from `GRANT_ISSUERS`. Grants are additive and appear without a
  redeploy — this is what makes new paid verifications light up automatically.

`GRANT_ISSUERS` (in `src/lib/platform.ts`) is `OPERATOR_PUBKEY` **plus a
dedicated `GRANT_PUBKEY`**. The grant key is separate from the operator so the
operator's fund-holding nsec never touches a server; its nsec lives only in the
Netlify env var `GRANT_NSEC`.

Users' own paid-claim events are **never** trusted as authorisation — they are
self-signed, so honouring them would hand out the badge for free. A claim is a
payment receipt; only a signed grant from a trusted issuer confers a badge.

### Automated verification backend

`netlify/functions/verify-claims.mjs` is a **scheduled** function (every 2 min).
For each paid claim it:

1. Reads claim receipts (kind 30078, `t=bch-nip05`) and existing grants from the
   relays. Existing grants are the replay memory — no database.
2. Confirms the claim's `fee` txid on the Bitcoin Cash chain (**0-conf**: a tx
   seen in the mempool counts) using the same explorers as
   `src/lib/paymentAudit.ts` (bchexplorer.cash, blockchair bitcoin-cash): it
   must pay `PLATFORM_FEE_ADDRESS` and be worth **≥ $1** (min $0.95) at the live
   BCH price.
3. Rejects a txid already used for another grant, and a name already held by a
   different pubkey (earliest claim wins).
4. Signs a grant with `GRANT_NSEC` and publishes it. The grant records the
   funding txid in a `fee` tag so it can't be replayed.

A crash here is safe: the function serves no users, so a failed run just retries
in 2 minutes — unlike the directory, which must never break.

### Structural limits

The BCH tip wallet is `Wallet.newRandom()` and is **not** derived from the Nostr
key, so a transaction carries no cryptographic link to a pubkey — the txid →
pubkey binding rests on the signed claim event. With 0-conf, a determined
attacker could double-spend the funding tx after a grant; for a $1 badge this is
economically pointless, and switching to 1-conf is a one-line change in the
backend.

Because the whole app verifies against one domain, the client fetches the full
directory once (rather than one `?name=` request per user per feed), merges live
grants, caches the result in `localStorage`, and refreshes every 10 minutes. If
the host is unreachable, previously-confirmed badges are honoured for a 24-hour
grace window rather than blinking out during an outage.

## BCH Live conventions (NIP-53)

BCH Live is built entirely on standard **NIP-53 Live Activities**, so
BCHNostr streams remain readable by any other Nostr client. The app adds
conventions on top of the standard tags rather than new kinds.

### Kind 30311 tags used

| Tag | Notes |
| --- | --- |
| `d` | Creator's pubkey for their main live slot; `<pubkey>:sched:<unix>` for a scheduled broadcast |
| `title`, `summary`, `image` | Stream title, description, thumbnail |
| `status` | `live`, `planned` or `ended` |
| `streaming` | Playback URL (HLS `.m3u8`, or a Twitch/YouTube/Kick/Rumble channel URL) |
| `starts` / `ends` | Scheduled or actual start, and end time |
| `heartbeat` | **App-specific.** Unix seconds, republished every 30s while live |
| `current_participants` | Viewer count, when the source platform reports one |
| `p` … `Host` | The stream host |
| `t` | Discovery tags — always `bch`, `bitcoincash`, `bch-live`, plus a category and free-form topics |

**Liveness** is derived from heartbeat age, not from `status` alone: a stream
tagged `live` whose newest `heartbeat` / `starts` / `created_at` is older than
`HEARTBEAT_TIMEOUT_SECS` (4 minutes) is treated as offline. This is what stops
a creator who simply closed their tab from appearing live indefinitely.

### Stream categories

Categories ride on the `t` tag with a `bch-cat-` prefix so relays index them
and `#t` filters work server-side, without colliding with free-form hashtags:

```jsonc
["t", "bch-cat-gaming"]   // Gaming
["t", "bch-cat-dev"]      // Development
```

The canonical list lives in `STREAM_CATEGORIES` (`src/lib/liveStream.ts`).

Business-profile categories follow the same pattern with a `bch-biz-cat-`
prefix (see Kind 30499 below).

### Live chat, tips and Super Chats

| Kind | Tagging | Purpose |
| --- | --- | --- |
| 1311 | `["a", "30311:<pubkey>:<d>", "", "root"]` | Live chat message. Threaded replies add `["e", <parent-id>, "", "reply"]` |
| 7 | `["e", <message-id>]` + `["a", <stream-coord>]` | Emoji reaction on a chat message |
| 9735 | `["p", <creator>]`, `["a", <stream-coord>]`, `["amount", <sats>]`, `["t", "bch-tip"]` | BCH tip receipt. Super Chats additionally carry `["t", "superchat"]` |

Tip receipt `content` is a JSON blob:

```jsonc
{ "amount_sats": 25000, "amount_usd": 1.00, "txid": "<bch-txid>", "message": "gg" }
```

**CashToken tips.** Tips can also be paid in a curated allowlist of fungible
CashTokens — currently PUSD, MUSD, RES, LIFT, FURU (see `src/lib/tipTokens.ts`).
A token tip receipt is still kind `9735` but carries `["currency", <SYMBOL>]`,
`["amount_token", <base-units>]`, `["token", <category-hex>]`, and both
`["t", "token-tip"]` and `["t", "bch-tip"]`. Its `content` uses `amount_token`
(the amount in the token's base units), `currency` (ticker), and `category`
instead of `amount_sats`.

The allowlist is resolved at runtime to concrete `{category, decimals,
priceUsd}` via the Cauldron DEX indexer (`src/lib/cauldron.ts`), keyed by
ticker; PUSD is anchored to its known category
`2469acc5afa4b10cb5b5c04afb89c3a3ffd61c5da9c01e26d00951cae2a02544` (2 decimals)
and never depends on a DEX pool. Tips are entered in **USD** and converted to
token base units via the live price (stablecoins = $1).

The recipient receives the **full** token amount. The platform fee is **1% of
the tip's USD value, collected in BCH** (not the token) — see
`calculatePusdFeeSats` + `PUSD_FEE_PERCENT`. Charging in BCH (8 decimals) means
even a sub-$1 micro-tip yields a real, collectable fee rather than rounding to
zero against a low-decimal token. The fee is a separate BCH output to
`PLATFORM_FEE_ADDRESS`, skipped only when below the BCH dust limit (546 sats).
The token dust (~1000 sats), miner fee, and platform fee all come from the
sender's BCH balance. Plain token *sends* (Settings, not tips) take no platform
fee. The generic send path is `useTipWallet.sendToken(address, category,
amountBase, { feeSats })`; `sendPusd` is a thin wrapper over it.

Older PUSD-only receipts may still use `["currency","PUSD"]` +
`["amount_pusd", …]` + `["t","pusd-tip"]`; readers should treat either tag
shape as a token tip.

Receipts are **social proof of an on-chain payment, not the payment itself** —
the BCH (or PUSD) moves in a real transaction, and the receipt is published
afterwards as fire-and-forget. Anyone can forge a receipt, so amounts are only
ever used for display and ranking, never for settlement or access control.

### Discovery ranking

Streams are **never ranked by viewer count alone** — that number is
self-reported by the streaming client, trivially spoofed, and often absent.
`scoreStream()` blends BCH tips (weighted highest, since they cost real
money), unique chatters, chat volume, reactions, shares and a weak viewer
signal, then applies retention and recency decay.

### Stream overlays

Overlay on/off preferences (recent tips, top supporter, goal progress,
donation ticker, follower alerts, Super Chat highlights) are a **local
creator preference**, stored in `localStorage` under
`bchnostr:stream-overlays:<pubkey>` rather than published to relays.

## BCH Rooms conventions (NIP-53 Meeting Spaces)

BCH Rooms are **peer-to-peer audio rooms**: audio is a WebRTC mesh between
the participants themselves, so there is no audio server and no third-party
provider. Only the coordination happens on Nostr.

Rooms reuse standard NIP-53 kinds wherever they exist, so a BCHNostr room is
visible to any other NIP-53 client:

| Kind | Purpose |
| --- | --- |
| 30312 | The room itself (NIP-53 meeting space, addressable) |
| 10312 | Per-participant presence + raised hand (NIP-53, replaceable) |
| 1311 | Room chat, `a`-tagged to the room coordinate |
| 25050 | **App-specific.** WebRTC signalling envelope (below) |

### Kind 30312 tags used

| Tag | Notes |
| --- | --- |
| `d` | Room slug, `[a-z0-9-]{1,48}` (see `slugifyRoom`) |
| `room` | Display name. `title` is also accepted when reading |
| `summary` | Description |
| `status` | `open`, `private` or `closed`. Closed rooms are hidden from discovery |
| `service` | Deep link back into the app for this room |
| `p` … `Owner` | The room host |
| `t` | Discovery tags — `bchnostr`, `audiospace` |

### Presence is the roster (kind 10312)

A room's participant list is derived **entirely from kind 10312 presence**,
never from WebRTC join/leave messages alone. This is deliberate: `leave` is
best-effort and never fires when a laptop lid closes, a tab is killed, or a
phone loses signal, so a roster built from it accumulates participants who
already left.

Because 10312 is *replaceable*, each participant simply re-publishes it on a
timer and absence is inferred from silence:

- republished every `PRESENCE_INTERVAL_MS` (30s)
- presence older than `PRESENCE_TIMEOUT_MS` (75s ≈ 2.5 intervals, so one
  dropped relay message does not evict a live participant) counts as gone
- a room is "live" only if it has fresh presence — an addressable 30312
  event persists forever and is never evidence that anyone is in the room

The raised hand is the standard `["hand", "1"]` tag on the same event, so it
needs no extra plumbing and survives a failed audio connection.

Presence is **self-reported and only ever trusted for its own author**. Any
pubkey may claim to be in any room — claiming presence *is* joining — but a
presence event can never say anything about another user. The same rule
applies to mute and hand state received over signalling: it is keyed on the
event author, so a peer cannot mute or raise a hand on someone else's behalf.

### Kind 25050 — WebRTC signalling

Ephemeral event carrying one signalling payload as JSON `content`.

```jsonc
{
  "kind": 25050,
  "tags": [
    ["a", "30312:<host-pubkey>:<slug>"],  // room scope
    ["p", "<recipient-pubkey>"]           // omitted for broadcasts
  ],
  "content": "<JSON payload, NIP-04 encrypted when addressed>"
}
```

Payload `type` is one of `join`, `leave`, `offer`, `answer`, `ice`, `state`.
`state` carries `muted` and `handRaised`, because WebRTC gives no reliable way
to observe a remote peer's mute (a disabled track still sends silence).

**`offer`, `answer` and `ice` payloads are always NIP-04 encrypted to the
recipient.** ICE candidates contain IP addresses, including local-network
addresses; publishing them in clear text to public relays would deanonymise
everyone in the room to any passive observer. `join` / `leave` are broadcast
unencrypted as they have no single recipient and carry only a role.

Signalling deliberately does **not** go through `useNostrQuery`: that hook
caches for 5 minutes and batches events, and a cached offer or a late ICE
candidate is worthless. `useRoomSignal` opens its own subscription and
dispatches each event on arrival.

The subscription filters on `#a` (the room) rather than `#p` (us), because
broadcasts carry no `p` tag and a `#p`-only filter would never deliver them;
directed events for other pubkeys are dropped client-side instead.

Because 25050 sits in the **ephemeral** range (20000–29999) relays do not
store it, so `since` cannot replay a `join` that was published before the
subscription was open. Joining therefore re-announces a few times over the
first seconds (`RoomAudioTransport.announce()`) so existing participants
reliably learn about a newcomer and send an offer.

### Mesh limits and TURN

A full mesh costs N² connections, so rooms use the speaker/listener split
real audio spaces use: speakers publish and subscribe to each other, while
listeners only subscribe. Upload bandwidth per speaker — not the speaker
count — is the practical ceiling; expect comfortable rooms in the ~10–20
range before an SFU is warranted. `RoomAudioTransport` is an interface for
exactly that reason: an SFU implementation can replace the mesh without
touching a component.

**STUN alone cannot connect every participant.** Behind symmetric NAT, CGNAT
(most mobile carriers) or a corporate firewall the handshake fails outright,
and the only fix is a TURN relay — a real server with real bandwidth cost.
No TURN server is configured, so `getTurnConfig()` reads one from
`localStorage` (`bchnostr:turn-config`) and the room UI **surfaces failed
peers explicitly** rather than showing an indefinite spinner. Peers that
cannot connect are shown greyed out with "can't connect", and a banner
explains why.

`TurnConfig.urls` accepts a list so all of a provider's ports can be kept —
`turns:…:443?transport=tcp` is the variant that survives firewalls blocking
UDP. `expiresAt` lets short-lived credentials be discarded once stale, since
expired credentials fail authentication on every attempt and are worse than
no TURN at all.

TURN providers split into two kinds, and the difference decides whether a
backend is needed:

- **Static long-term credentials** (ExpressTURN, coturn with `lt-cred-mech`)
  can live in the client. `buildStaticTurnUrls(host)` expands a hostname
  into the UDP/TCP/TLS-443 URL set, and the operator pastes the username and
  password into Settings → Admin → *BCH Rooms Relay*. **No backend.** The
  accepted trade-off is that anyone reading the bundle can reuse the
  credential; it only buys metered relay bandwidth, never user data, and can
  be rotated from the provider dashboard.
- **Short-lived credentials minted from a secret** (Cloudflare Realtime,
  coturn with `use-auth-secret`) *require* a server endpoint, because the
  long-term secret must never reach a browser.

The operator panel tests credentials by creating an `RTCPeerConnection` with
`iceTransportPolicy: 'relay'` and watching for a `typ relay` candidate. That
is the only honest check: a saved-but-broken config is worse than none, since
it looks configured while helping nobody. Publishing is gated on that test
passing, for the same reason.

### Distributing the relay config (kind 30078, `d = bchnostr/turn-config`)

Rather than hard-coding relay credentials into the bundle, the operator
publishes them as NIP-78 app data:

```jsonc
{
  "kind": 30078,
  "tags": [["d", "bchnostr/turn-config"], ["alt", "BCH Rooms TURN relay configuration"]],
  "content": "{\"urls\":[\"turn:…:3478?transport=udp\", …],\"username\":\"…\",\"credential\":\"…\"}"
}
```

The point is **rotation without a redeploy**: a static credential sits in
every visitor's browser, so being able to swap it in seconds matters when a
free tier is exhausted or abused. Publishing `{}` withdraws the relay from
all clients.

**TRUST BOUNDARY:** this event is only honoured from `OPERATOR_PUBKEY`. Any
pubkey can publish kind 30078 with this `d` tag, and an attacker who could
substitute their own relay would route every participant's audio through
themselves. `useSharedTurnConfig` filters on `authors` and re-checks
`ev.pubkey` before caching — the `d` tag alone is never sufficient.

Resolution order is local override → operator-published → STUN only, so the
operator can test a candidate relay without affecting anyone else. Note the
credential is public either way (as it would be if bundled); the mitigation
is rotation, not secrecy.

### Mobile constraints

Rooms are mostly used on phones, which is also where the platform fights
back. Handled explicitly rather than left to fail:

- **Background timers freeze.** A locked or backgrounded phone stops
  main-thread `setInterval`, which would stop the presence heartbeat and
  evict a user who is still listening. The heartbeat therefore runs on
  `startUnthrottledInterval` (Web Worker), like the live-stream heartbeat.
- **Screens lock.** `useWakeLock` holds a Screen Wake Lock while in a room
  and re-acquires it on `visibilitychange` (the browser drops it when
  hidden). Unsupported on iOS Safari, so it is strictly best-effort.
- **Autoplay is blocked.** Mobile browsers refuse audio without a user
  gesture and fail *silently* — the user just hears nothing. Remote audio
  elements set `playsinline` (iOS otherwise refuses inline playback), and a
  failed `play()` raises `onAudioBlocked` so the UI can show a "tap to
  enable sound" bar wired to `resumeAudio()`.
- **iOS PWAs cannot use the microphone.** WebKit bug 185448: `getUserMedia`
  fails inside an installed home-screen app even though it works in Safari.
  This app ships `display: standalone`, so installed iPhone users hit it by
  default. `micBlocker()` detects the combination and the join UI hides
  "Join with mic", offering listen-only plus a hint to open the site in
  Safari — instead of a permission failure that looks like a bug.

## Recognition badges (client-side, no new kinds)

Beyond the paid verified badge and the time-based early-adopter badges, the
profile shows **activity-based recognition badges** (`src/lib/badges.ts`,
`getActivityBadges`). These are *public* badges — distinct from the private
trust score, which is never shown — earned by measurable participation:
posting (kind 1), replying, tips sent / received (kind 9735), crowdfund
pledges, and unique active days.

They introduce **no new event kinds**. They are derived entirely from the same
activity signals the trust score already gathers (`TrustSignals` in
`src/lib/trustScore.ts`), so `ProfilePage` renders them from
`useTrustScore(pubkey).signals` with zero extra relay queries. Each category
(posting, replies, tips sent, tips received, crowdfunding, consistency) awards
the single highest tier the user qualifies for.

## Custom kinds defined by this app

| Kind | Purpose |
| --- | --- |
| 7027 | Embed widget analytics ping (views / donate clicks) |
| 7687 | Community flag / operator ban |
| 25050 | BCH Rooms WebRTC signalling (documented above, under BCH Rooms) |
| 30100 | P2P exchange offer |
| 30101 | P2P exchange trade |
| 30499 | Business profile |
| 34781 | Time Capsule (timelock-encrypted message) |

### Kind 7027 — Embed widget analytics

A creator's **Creator Support goal** can be embedded on external websites as a
live widget (`/embed/goal/<npub>`, see `lib/embed.ts` +
`pages/EmbedWidgetPage.tsx`). Each widget records **basic, privacy-preserving
analytics** as kind `7027` pings so the creator can gauge reach.

- Signed by a **throwaway per-browser keypair** (`generateSecretKey`), never a
  BCHNostr login identity. No PII, no funds, no link to the viewer.
- `["p", "<creator-pubkey>"]` — the creator whose goal the ping is about.
- `["t", "bch-embed"]` — discovery tag.
- `["action", "view" | "donate_click"]` — what happened. A `view` is
  de-duplicated per creator per browser session; a `donate_click` fires each
  time the widget's Donate button is pressed (which opens the real, non-
  custodial `/support?creator=<pubkey>` page).

```jsonc
{
  "kind": 7027,
  "content": "",
  "tags": [
    ["p", "<creator-pubkey>"],
    ["t", "bch-embed"],
    ["action", "view"]
  ]
}
```

A creator tallies reach by querying `{ kinds: [7027], "#p": [<their-pubkey>] }`
and grouping by the `action` tag. Because the signer is anonymous and the range
is a regular (stored) kind, these are best-effort, low-trust counts — fine for
"how many views / clicks", not for anything security-sensitive.

### Kind 34781 — Time Capsule

An addressable event holding a message that is unreadable — by anyone,
including its author and the operator — until a chosen future date.

**Sealing is paid.** A standard capsule costs $0.99, charged in BCH to the
platform wallet (`PLATFORM_FEE_ADDRESS`) at the live exchange rate. The
capsule event is **only created after the BCH payment resolves** (see
`CreateCapsuleModal`); a crash between pay and publish is recovered from a
local `bchnostr:capsule-pending` record so a paid capsule is never lost.

**There is no key-custody server.** The message is timelock-encrypted in the
browser with [drand](https://drand.love) via `tlock-js` (the same scheme as
drand's "timevault"). drand's League of Entropy emits verifiable randomness
on a fixed 3s schedule; the symmetric key can only be reconstructed once the
drand *round* covering the unlock time has been emitted. Before that moment
the `content` is mathematically un-openable; after it, **any** client can
decrypt locally with no operator trust and no per-capsule server state. This
is deliberately stronger than "a backend releases the key on the unlock
date", which would let the host (or a breach) read sealed messages early.

```jsonc
{
  "kind": 34781,
  "content": "<armored tlock (age) ciphertext — opaque until unlock>",
  "tags": [
    ["d", "bchnostr/capsule/<random-hex>"],
    ["t", "bch-time-capsule"],
    ["t", "bch"],
    ["title", "<public, always-readable title>"],
    ["visibility", "public" /* | "addressed" | "private" */],
    ["unlock", "<unix-seconds unlock time>"],
    ["round", "<drand round the ciphertext is locked to>"],
    ["p", "<recipient-pubkey>"],   // only when visibility === "addressed"
    ["txid", "<BCH payment txid>"] // proof the seal was paid for
  ]
}
```

Only `content` (the ciphertext) is secret; every tag is public metadata used
to render the card, countdown, and recipient before unlock. The plaintext
message is never uploaded or stored anywhere — it exists only in the author's
browser at creation and in a reader's browser after the unlock time.

**Trust boundary.** A capsule is a user-owned addressable event: the `d` tag
is not a trust boundary and the `txid`/`title` are self-asserted. Payment can
be independently verified on-chain against `PLATFORM_FEE_ADDRESS` if needed.
The design is text-only today; premium tiers (longer messages, media, BCH
gifts, multiple recipients, featured public capsules, custom designs) can be
layered on via `CAPSULE_TIERS` without touching the encryption or payment
code.

### Kind 7687 — Community flag / operator ban

Regular event used for two related moderation actions, distinguished by the
`t` tag.

**Community spam flag** — published by any user:

```jsonc
{
  "kind": 7687,
  "tags": [
    ["t", "bchnostr-flag"],
    ["e", "<flagged-event-id>"],
    ["p", "<flagged-author-pubkey>"],
    ["alt", "Spam flag on a BCHNostr post"]
  ],
  "content": "<optional reason>"
}
```

Flags are weighted by the flagger's trust score and only hide content once a
threshold is crossed.

**Operator ban / unban** — only honoured when authored by `OPERATOR_PUBKEY`:

```jsonc
{
  "kind": 7687,
  "tags": [
    ["t", "bchnostr-ban"],        // or "bchnostr-unban"
    ["p", "<banned-pubkey>"],
    ["alt", "Site-wide ban on BCHNostr"]
  ],
  "content": "<optional reason>"
}
```

Ban queries **must** filter `authors: [OPERATOR_PUBKEY]`; otherwise anyone
could ban anyone.

### Kind 30100 — P2P exchange offer

Addressable order-book entry for the non-custodial BCH/fiat exchange. The
`d` tag is the offer id; `content` is a JSON blob describing the offer.

```jsonc
{
  "kind": 30100,
  "tags": [
    ["d", "<offer-id>"],
    ["t", "bch-p2p-exchange"],
    ["alt", "A peer-to-peer Bitcoin Cash trade offer"]
  ],
  "content": "{\"side\":\"sell\",\"minSats\":100000,\"maxSats\":5000000,\"fiatCurrency\":\"USD\",\"priceType\":\"market\",\"premiumPct\":2,\"paymentMethods\":[\"cashapp\"],\"status\":\"open\"}"
}
```

### Kind 30101 — P2P exchange trade

Addressable event tracking the state machine of a single trade (open →
in_progress → completed / cancelled / disputed), including fidelity-bond
UTXO references. Trade chat rides on NIP-17 kind 14 DMs; settlement is a
direct on-chain BCH transaction.

```jsonc
{
  "kind": 30101,
  "tags": [
    ["d", "<trade-id>"],
    ["t", "bch-p2p-exchange"],
    ["p", "<counterparty-pubkey>"],
    ["alt", "A peer-to-peer Bitcoin Cash trade"]
  ],
  "content": "{\"status\":\"in_progress\",\"amountSats\":250000,\"bond\":{...}}"
}
```

Both 30100 and 30101 are addressable and therefore always queried with an
`authors` filter (or, for the public order book, validated per-event before
being trusted).

### Kind 30499 — Professional profile

An **addressable professional profile**: the structured, discoverable identity of
a Bitcoin-Cash-accepting business, creator, organization, or developer.
It is the canonical "business page" concept for BCHNostr and any interoperating
app (e.g. a POS like BCHPay.cash).

**Professional type.** The profile carries a `bch-pro-<type>` `t` tag naming one
of `business` | `creator` | `organization` | `developer` | `other`
(also mirrored as `proType` in `content`). Readers must treat a profile with
**neither** signal as `business` — that is what every profile published before
the type existed looks like, and they must keep working unchanged. (A legacy
value of `podcast`, from before podcasts were split out, likewise normalizes to
`business`.)

The type is a **label, not a trust claim**, and it is self-asserted, so nothing
security-relevant may ever depend on it. Note that podcasts are **not** a
professional type — they are a fully standalone feature (kind 30078, below) with
no relationship to kind 30499.

**Design principles**

- **BCHNostr owns the format; sources merely conform to it.** A business profile
  is defined by *this event*, not by the tool that produced it. BCHPay is one
  privileged source, but a business can equally be created self-service in
  BCHNostr, or by any other Nostr tool that publishes the same event. Nothing in
  the reader path may depend on a single origin.
- **The account IS the business.** The event is authored by the business's own
  keypair, so `pubkey` *is* the business identity. Its kind 0 (name, picture,
  about, `nip05`, `website`) supplies the display basics; kind 30499 layers the
  commerce-specific fields on top. A business is therefore any pubkey that has
  published a 30499 — whether that key was minted by a POS, generated in
  BCHNostr, or (legacy) is a person's personal key wearing a "business" hat.
- **Business Pages are separate identities (preferred).** BCHNostr creates a
  business as its own freshly-generated keypair — a *Business Page* — distinct
  from the owner's personal account, with its own profile, posts, and (because
  the tip wallet is keyed per-pubkey) its own BCH tip wallet. The owner holds the
  Page's key in-app and switches into it to act as the business. The owner ⇄ Page
  link is published in both directions (see **Business ownership** below). Older
  profiles where a personal key also carries a 30499 remain valid and are read
  identically; the Page model is simply the recommended way to create new ones.
- **Addressable, single-instance.** The `d` tag is the fixed literal
  `bchnostr/business` so each pubkey has exactly one primary profile that newer
  events replace. (A future multi-location business could use
  `bchnostr/business/<slug>`; readers must treat any non-primary `d` as
  secondary.)
- **Author-filtered, never trusted by `d` alone.** Like every addressable kind
  here, queries filter by `authors` (or validate per-event). A `d` tag is not a
  trust boundary — anyone can publish a 30499 claiming to be anyone.

**Event shape**

```jsonc
{
  "kind": 30499,
  "tags": [
    ["d", "bchnostr/business"],
    ["t", "bch-business"],                 // relay-indexable discovery tag (required)
    ["t", "bch-pro-business"],             // professional type, `bch-pro-` prefix
    ["t", "bch-biz-cat-food"],             // category, `bch-biz-cat-` prefix (optional)
    ["name", "Satoshi's Coffee"],          // convenience copy of kind 0 name
    ["bch", "bitcoincash:qq…"],            // primary receiving address (CashAddr)
    ["g", "u4pruydqqvj"],                  // NIP-52 geohash for map/near-me (optional)
    ["location", "123 Main St, Springfield"], // human-readable address (optional)
    ["source", "bchpay", "31990:<pubkey>:<d>"], // origin marker (see below, optional)
    ["alt", "A Bitcoin Cash business on BCHNostr"]
  ],
  "content": "{ …JSON, see below… }"
}
```

`content` is a JSON blob for richer, non-indexed fields:

```jsonc
{
  "proType": "business",              // must match the bch-pro- t tag
  "category": "food",                 // must match the bch-biz-cat- t tag
  "tagline": "Best flat white in town",
  "description": "…",
  "phone": "+1…",
  "email": "hi@…",
  "website": "https://…",
  "hours": { "mon": "07:00-15:00", "tue": "07:00-15:00", "…": "" },
  "onlineOnly": false,
  "acceptsCashtokens": true,
  "socials": { "x": "…", "telegram": "…" },
  "gallery": ["https://…"]             // image URLs (sanitize before render)
}
```

**Discovery.** The directory/map queries
`{ kinds: [30499], "#t": ["bch-business"] }`, optionally narrowing by category
(`#t: bch-biz-cat-<x>`) the same way BCH Live categories work. Location search
uses the `g` (geohash) tag. Because this is public UGC, the *list* needs no
author filter, but any **trust badge** rendered on a card is computed per-event
(see below) — never inferred from the presence of the event.

**The verification ladder.** A 30499 grants *presence*, not *trust*. Badges are
layered from independent signals BCHNostr already has, strongest first:

| Tier | Signal | Provable? |
| --- | --- | --- |
| **POS-verified** | `["source","bchpay",…]` **and** the business's on-chain activity to its `bch` address, corroborated by a signed grant (see `source` below) | Yes — real payments |
| **BCHNostr-verified** | a paid, time-limited, issuer-signed grant (kind 30078, `bch-business-verify`) — see "Paid business verification" below | Yes — paid on-chain, issuer-signed |
| **NIP-05 verified** | kind 0 `nip05` confirmed by the paid-verification directory (`src/lib/nip05verify.ts`) | Yes — paid on-chain |
| **Self-listed** | a 30499 exists, nothing more | No |
| **Community-vouched** | reviews / trust score / merchant referrals (`src/lib/trustScore.ts`) | Earned |

The `source` tag is a *claim* by the author, so on its own it earns **no badge**
— exactly like the NIP-05 model where a self-signed claim is only a receipt. The
"POS-verified" badge is only shown when a **trusted issuer** (BCHPay's published
grant key, added to a `BUSINESS_SOURCE_ISSUERS` allow-list alongside the
existing `GRANT_ISSUERS`) has signed an attestation for that pubkey. This keeps
the reader path source-agnostic: a fake `source: bchpay` tag buys nothing.

**Paid business verification (kind 30078 — `bch-business-verify`).** A PAID,
time-limited verification layer over the existing 30499 identity
(`src/lib/businessVerify.ts`). It creates no keypair, wallet, or second merchant
database — it reuses the 30499 author pubkey, the in-app BCH wallet
(`useTipWallet` → `PLATFORM_FEE_ADDRESS`), the on-chain audit
(`src/lib/paymentAudit.ts`), and the operator-grant trust model. All side-data
rides on NIP-78 app data (kind 30078), distinguished by `d`/`t` tags:

| `d` tag | `t` tag | Author | Meaning |
| --- | --- | --- | --- |
| `bchnostr/business-verify` | `bch-business-verify-claim` | the **business** | a self-signed **claim** (payment receipt carrying the `txid`). Proves nothing on its own; only yields a `PENDING` state. |
| `bchnostr/business-verify-grant/<business-pubkey>` | `bch-business-verify` | a **trusted issuer** (`GRANT_ISSUERS`) | the **grant** — the actual trust boundary. Carries the verification window (`startAt`/`expiresAt`), the audited `txid`, and a `revoked` flag. |
| `bchnostr/business-verify-config` | — | the **operator** | the admin-configurable yearly fee in USD (default $10, charged in BCH at the live rate). |

The lifecycle mirrors paid NIP-05: the business pays the fee to
`PLATFORM_FEE_ADDRESS`, publishes a claim (→ `PENDING`), and a trusted issuer
confirms the payment on-chain and publishes a grant (→ `VERIFIED`). Verification
lasts 365 days and is renewable; revocation is a fresh grant with `revoked:true`
and never deletes the business identity or its content.

Issuance is **automated** by a scheduled Netlify function
(`netlify/functions/verify-business.mjs`, sibling of the NIP-05
`verify-claims.mjs`). Every 2 minutes it reads claims, confirms each recorded
txid on the BCH chain (0-conf, via the same two explorers as
`src/lib/paymentAudit.ts`), checks the paid amount clears the admin-configured
fee (≥ 80% tolerance), and signs a grant with the `GRANT_NSEC` key. It respects
operator revocations (won't auto-re-grant a revoked business unless it pays
again after the revocation), never replays a txid, and extends from the current
expiry on renewal so paid time is never lost. The operator can also grant/revoke
manually at any time — both paths write the identical grant event. Consumers **must** only
ever honour grants author-filtered to `VERIFY_GRANT_ISSUERS` — a grant, config,
or lowered fee from any other key is meaningless (enforced in
`parseVerificationGrant` / `parseVerifyFeeConfig`).

Once verified, the app stamps a self-asserted convenience marker onto the
EXISTING 30499 profile — a `["t","bch-verified-business"]` tag plus
`["verified","bchnostr","<expiry>"]` — so the merchant-discovery query (which BCH
Local consumes) can badge verified merchants server-side without a second lookup.
This marker is a hint only; the authoritative signal is always the issuer-signed
grant, so readers still confirm against `parseVerificationGrant`.

What it MEANS: "this business completed BCHNostr's business verification
process." It is **not** a claim the business is currently accepting BCH, **not** a
government/legal verification, and **not** a BCHPay requirement. The badge
(`src/components/VerifiedBusinessBadge.tsx`) never renders "Currently accepting
BCH". Owner flow lives in `src/components/VerifyBusinessSection.tsx`; operator
tools (fee config, manual grant, revoke/restore) in
`src/components/BusinessVerificationAdmin.tsx`; reads in
`src/hooks/useBusinessVerification.ts`.

**Paying a business.** A business profile carrying a `bch` address gets a
**Pay** button (`src/components/PayBusinessButton.tsx`) for the *online* payment
case that an in-person POS does not cover. The customer enters an arbitrary
amount and either pays from the in-app BCH wallet or scans a **BIP21** URI
(`bitcoincash:<addr>?amount=…&label=…`) with any external wallet.

A completed in-app payment publishes a receipt reusing kind `9735`, tagged
`["t","bch-payment"]` (rather than `bch-tip`) so payments and tips stay
distinguishable:

```jsonc
{
  "kind": 9735,
  "tags": [
    ["p", "<business-pubkey>"],
    ["amount", "<sats>"],
    ["t", "bch-payment"]
  ],
  "content": "{\"amount_sats\":25000,\"amount_usd\":1.00,\"txid\":\"<bch-txid>\",\"message\":\"Payment to Satoshi's Coffee\"}"
}
```

As with tips, this receipt is **social proof of an on-chain payment, not
settlement** — it is forgeable, is never used for access control, and BCHNostr
performs **no on-chain verification** of business payments. The business
reconciles receipts in its own wallet. Verifying an arbitrary-amount payment to
a single static address is not reliably possible (you cannot attribute an
incoming tx to a specific customer), so nothing in the app is gated on one.

**Relationship to merchant listings (kind 30023, `t=bch-merchant`).** The legacy
merchant directory stays as a lightweight, fee-based, *self-listed* tier. A
30499 profile is the richer, identity-bearing successor; a business that has both
is shown once, preferring the 30499 and folding the higher badge in. New
first-class businesses should publish 30499.

**Interaction & the two-app boundary.** Because the profile is authored by the
business's own key, *anything the business does as itself must be signed where
that key lives.* A business onboarded through the BCHPay PWA holds its key there
(non-custodial, on-device), so it **publishes and replies from BCHPay**; BCHNostr
reads and displays. A business that logs into BCHNostr directly with the same
nsec can post/reply natively. BCHNostr therefore treats 30499 (and any
business-authored kind 1 / 1111 replies) as **read + display**, and never assumes
it can sign on a business's behalf. Reviews of a business are ordinary NIP-22
kind 1111 comments scoped to the `30499:<pubkey>:bchnostr/business` coordinate.

### Business ownership (kind 30078 — `bchnostr/businesses` + `bchnostr/operator`)

When a Business Page is created in BCHNostr as its own identity, the link between
the operating **owner** (a personal account) and the **Page** is published in
**both directions** so either side proves it and neither can forge the other:

- **Owner → Pages.** Signed by the owner. `kind 30078`, `d = bchnostr/businesses`,
  `t = bch-biz-owner`, one `p` tag per owned Page pubkey. The authoritative list
  of Pages an account operates.
- **Page → owner.** Signed by the Page. `kind 30078`, `d = bchnostr/operator`,
  `t = bch-biz-operator`, a single `p` tag naming the owner. Proves the Page
  accepts that operator.

```jsonc
// Owner's list of Pages (signed by the owner)
{ "kind": 30078, "tags": [
    ["d", "bchnostr/businesses"], ["t", "bch-biz-owner"],
    ["p", "<page-pubkey-1>"], ["p", "<page-pubkey-2>"]
  ], "content": "{\"businesses\":[\"<page-pubkey-1>\",\"<page-pubkey-2>\"]}" }

// A Page pointing back at its owner (signed by the Page)
{ "kind": 30078, "tags": [
    ["d", "bchnostr/operator"], ["t", "bch-biz-operator"],
    ["p", "<owner-pubkey>"]
  ], "content": "{\"owner\":\"<owner-pubkey>\"}" }
```

A link is **mutually verified** only when both events agree (owner lists the Page
**and** the Page names that owner). As everywhere in this doc, a `p` tag is a
signed claim, not a trust boundary: consumers that act on the link must check both
directions and filter by the expected author.

**Key custody.** Unlike a personal account (whose key may live in an extension or
remote signer), a Page's key is app-held (an nsec in `localStorage`, alongside the
personal one). The owner is shown it once at creation and can re-reveal it in
Settings while acting as the Page. This is a deliberate UX trade with a real cost
in a threat model where XSS is catastrophic; the key, the identity registry
(`bchnostr:business-identities`), and the owner-session stash survive crash
recovery so a reset never strands a Page.

### Sponsored business ads (kind 30078 — `bch-business-ad`)

A **verified** Business Page can pay BCH to appear as a clearly-labeled
**Sponsored** card woven into the main community feed. The ad is a NIP-78
app-data event **signed by the business it promotes**, so the author IS the
advertiser — there is no way to buy an ad pointing at someone else.

| `d` tag | `t` tag | author | meaning |
| --- | --- | --- | --- |
| `bchnostr/business-ad/<business-pubkey>` | `bch-business-ad` | the **business** | one active ad per business (newest replaces older). Carries the paid `txid`, `priceSats`, `expiresAt`, `durationDays`, and an optional sanitized `headline`. |

```jsonc
{
  "kind": 30078,
  "tags": [
    ["d", "bchnostr/business-ad/<business-pubkey>"],
    ["t", "bch-business-ad"],
    ["txid", "<bch-txid>"],
    ["expiration", "<unix-secs>"],   // NIP-40: relays may auto-prune
    ["alt", "A sponsored business promotion on BCHNostr"]
  ],
  "content": "{\"businessPubkey\":\"<self>\",\"priceSats\":..,\"bidUsd\":5,\"durationDays\":7,\"expiresAt\":..,\"txid\":\"<bch-txid>\",\"headline\":\"...\"}"
}
```

**Pricing.** Flat USD tiers, converted to sats at purchase against the live
BCH price (never a hard-coded sat amount): **$1 / 1 day**, **$5 / 1 week**,
**$15 / 1 month**. Payment goes to `PLATFORM_FEE_ADDRESS` from the business's
own in-app tip wallet — the same rails as boosts and verification.

**Eligibility is enforced entirely on the reader side** (`useBusinessAds`),
never trusted from the event. A card renders only when **all** hold:

1. `content.businessPubkey === event.pubkey` (parse rejects otherwise) — the
   ad can only promote its own signer.
2. The ad has not expired.
3. The author is **currently verified** via an issuer-signed grant
   (`bch-business-verify`, authors filtered to `GRANT_ISSUERS`). A
   self-asserted marker does **not** qualify.
4. The `txid` is confirmed **on-chain** to the platform wallet
   (`verifyBoostPayment`), with a short grace window for a fresh mempool tx.

If verification lapses, the ad stops showing even though it was paid for.
Ads are ranked by amount paid (highest first), capped (3; fewer in data-saver),
and woven into the community feed at positions offset from the post-boost
slots so the two never collide. The card (`SponsoredBusinessCard`) is labeled
**Sponsored** with a tooltip stating it is a paid placement, not an organic
recommendation — consistent with every other paid surface. Owner flow:
`src/components/PromoteBusinessSection.tsx`; model + parse/verify:
`src/lib/businessAd.ts`.

## Podcasts

BCHNostr is a **discovery, discussion, promotion and monetization layer** for
podcasts. It is emphatically **not** a podcast host. The division of labour is
the whole design:

| Concern | Owner |
| --- | --- |
| Identity | Nostr — the creator's existing key. No second account. |
| Audio hosting | The creator's existing podcast host, via their RSS feed. |
| Episode metadata | The RSS feed — the single source of truth. |
| Discovery | BCHNostr (`/podcasts`). |
| Discussion | Nostr — NIP-22 comments on a NIP-73 external id. |
| Payments | Bitcoin Cash — the existing tip / membership / goal rails. |
| Promotion | BCHNostr — the existing boost auction. |

Three hard rules follow, and the implementation depends on all of them:

1. **Audio is never hosted, copied, cached, or proxied.** Playback points a plain
   `<audio src>` at the URL in the creator's own feed. Only the (small) RSS XML
   passes through the CORS proxy, because podcast hosts do not send CORS headers.
2. **Episodes are never published to Nostr.** No event ever contains episode
   audio. Events reference an episode by its NIP-73 id and nothing more.
3. **Everything from a feed is untrusted input.** See *Feed safety* below.

### Kind 30078 — Podcast show (`d = bchnostr/podcast`)

A podcast is a **fully standalone feature**. This show event is the *only* thing
that makes a pubkey a podcast — it has **no relationship to the kind 30499
professional profile**. Discovery queries these show events directly.

```jsonc
{
  "kind": 30078,
  "tags": [
    ["d", "bchnostr/podcast"],
    ["t", "bch-podcast"],                    // relay-indexable discovery tag (required)
    ["t", "bch-pod-cat-bitcoin"],            // category, `bch-pod-cat-` prefix
    ["name", "The Bitcoin Cash Show"],
    ["feed", "https://feeds.example.com/show.xml"],  // https only
    ["i", "podcast:guid:c90e609a-…"],        // NIP-73 feed guid, when the feed has one
    ["k", "podcast:guid"],
    ["alt", "A podcast on BCHNostr"]
  ],
  "content": "{ …JSON… }"
}
```

`content`: `{ name, description, image, feedUrl, website, hosts[], category,
bch, guid }`. A show with **no valid https `feedUrl` is dropped by the parser** —
without a feed there is nothing to display.

**Where setup lives.** Connecting a podcast happens on the **BCH Podcasts page**
(`/podcasts`, via `components/PodcastSetup.tsx`). Publishing there writes only this
30078 show event. Using **Disconnect** on the setup panel publishes an **empty**
30078 with the same `d` tag, retiring the show. Nothing else on the account is
ever touched.

### Episodes and the NIP-73 identity

Episodes exist only in the feed. Each is identified by its RSS `<guid>` expressed
as a NIP-73 external id:

```
["i", "podcast:item:guid:<rss-guid>"], ["k", "podcast:item:guid"]
```

Because a guid may be a URL, contain slashes, or be very long, in-app routes use
a short FNV-style hash of it (`episodeSlug`) — `/podcasts/<pubkey>/<slug>` — which
is resolved back to an episode against the feed. The **full guid**, never the
slug, is what goes on the wire.

**Discussion** is NIP-22 kind `1111` rooted on that external id: `I`/`i` = the
`podcast:item:guid:…` id, `K`/`k` = `podcast:item:guid`, plus a `p` tag for the
podcaster so they are notified. **Reactions** are NIP-25 kind `7` carrying the
same `i`/`k` pair. Both are therefore portable: any client implementing NIP-22 +
NIP-73 addresses the same thread, and neither duplicates any audio.

**Sharing** an episode publishes an ordinary kind `1` containing the podcast
name, episode title, the creator's own episode URL, and a link back to the
BCHNostr episode page — plus the `i`/`k` pair so the note joins the same
conversation. Again: pointers only, never audio.

### Kind 30078 — Podcast follows (`d = bchnostr/podcast-follows`)

"Follow podcast" is deliberately **not** a kind-3 contact-list follow:
subscribing to a show must not silently reshape someone's social graph, and a
corrupted podcast list is a far less severe failure than a wiped contact list.
One addressable event per user holds a `p` tag per followed creator. Follower
counts are computed by counting distinct authors of lists that `p`-tag the show,
which is relay-dependent and therefore **approximate**.

### Kind 30078 — Podcast promotion (`t = bch-podcast-boost`)

Reuses the existing boost auction rather than adding an advertising engine: the
same name-your-price bidding, the same 6-hour window, the same platform wallet,
the same `canPurchaseBoost` trust gate as post boosts, and the same
**publish-then-pay** ordering so a denied signature or a failed relay costs the
user nothing. `content` is `{ target: 'show' | 'episode', podcastPubkey,
episodeGuid, priceSats, expiresAt, boostedBy, bidUsd }`; the `d` tag keys the
target so re-promoting replaces rather than stacks.

As with every other boost in this app, a boost **event proves nothing about
payment** — it is self-signed and published before the BCH moves. `expiresAt` is
clamped to `created_at + 6h` on read so a fabricated expiry cannot buy a
permanent slot. Promoted shows are surfaced first in discovery and labelled
"Promoted", and are **not** allowed to hijack an explicit sort or search.

### Feed safety

RSS is third-party input from an origin BCHNostr does not control, so
`src/lib/podcast.ts` is the single sanitizing boundary and no consumer re-parses
raw feed text:

- **URLs** (`safeUrl`) must be absolute `http(s)` with no embedded credentials;
  anything else — `javascript:`, `data:`, `file:` — becomes `''`. Feed URLs
  themselves must be **https** (an http feed is a mixed-content failure anyway).
- **Text** (`stripHtml`) has `<script>`/`<style>` blocks removed with their
  contents, all remaining tags stripped, and entities decoded by an explicit
  table — **not** via `innerHTML`, which would execute the very markup being
  defended against. Output is length-capped.
- Nothing from a feed is ever passed to `dangerouslySetInnerHTML`.
- Feeds are capped at 8 MB and 300 episodes, and fetches time out at 20 s.

### Caching and failure

Feeds are cached in `localStorage` under `bchnostr:podcast-feed:<url>` and read
**cache-first**, so navigating the app never re-fetches a feed. A stale entry
triggers one background refresh (≤ 1/hour on success, ≤ 1/10 min after a
failure), and concurrent callers are coalesced into a single request.

Every failure mode a third-party feed can present — offline, timeout, an HTML
error page, 40 MB of XML, a deleted episode, changed artwork, duplicate guids —
resolves to a typed error rather than an exception. **On failure the previously
cached episodes are preserved**, so a feed that goes down degrades its own page
with an explanatory notice and nothing else. Each podcast route additionally sits
behind its own page-level `ErrorBoundary`.

### Analytics honesty

BCHNostr can only measure what happens inside BCHNostr: **page views** and
**play clicks**. It cannot see downloads from the creator's host, nor listening
duration. The UI therefore counts and labels "play clicks" and states explicitly
that these are **not** actual listens, directing creators to their host for real
numbers. Counters are per-browser `localStorage` tallies (`bchnostr:podcast-stats`)
and are presented as such — there is no server, no cross-user aggregation, and no
tracking. "Popular" rankings are built only from signals that genuinely exist
(followers, tips, local play clicks), never from an invented play count.

## BCH Video

BCHNostr is a **discovery, viewing, discussion, promotion and monetization**
layer for video. Like Podcasts, it is emphatically **not** a video host. The
division of labour is the whole design (`src/lib/video.ts`):

| Concern | Owner |
| --- | --- |
| Identity | Nostr — the creator's existing key. The channel *is* the pubkey; there is no second account. |
| Video hosting | The creator's existing provider — YouTube, PeerTube, Blossom / NIP-96, or a direct media URL. |
| Video metadata | One small addressable Nostr event per video (kind 34235). |
| Discovery | BCHNostr (`/videos`). |
| Discussion | Nostr — NIP-22 kind 1111 comments on the video's coordinate. |
| Payments | Bitcoin Cash — the existing tip / boost / membership rails. |
| Promotion | BCHNostr — the existing boost auction. |

Three hard rules, and everything downstream depends on them:

1. **Video bytes are never hosted, copied, transcoded, cached or proxied** by
   BCHNostr. The event stores a URL and playback happens from its origin. Only
   tiny oEmbed JSON documents pass through the shared read-only CORS proxy.
2. **Metadata rides on an existing structure** — NIP-71 addressable video
   events — so a future Nostr-native video protocol can be adopted without
   rebuilding the feature.
3. **Everything in a video event is untrusted, even though it is signed.** A
   signature proves authorship, not that a title is free of markup or that a
   thumbnail URL is safe in an `img src`. `src/lib/video.ts` is the single
   sanitizing boundary; no component re-parses raw event content.

### Kind 34235 — Video (NIP-71 addressable)

Addressable (rather than the regular kind 21) so a creator can fix a typo,
re-point a moved URL, or refresh a thumbnail **without orphaning the discussion
thread, the tips, or the playlists that reference it**. The `d` tag is a short,
url-safe FNV-style hash of the *canonical* source URL, so re-adding the same
video replaces the existing entry rather than duplicating it, and the id is safe
to place in a route path segment (a raw URL is not).

```jsonc
{
  "kind": 34235,
  "tags": [
    ["d", "<shortHash(provider:id)>"],
    ["title", "How Bitcoin Cash scales"],
    ["published_at", "1710000000"],
    // NIP-92 imeta — NIP-71's canonical home for the media pointer, so any
    // NIP-71 client can play the video with no knowledge of BCHNostr.
    ["imeta", "url https://youtu.be/…", "image https://…/thumb.jpg", "duration 615"],
    // NIP-71 origin: platform, external id, original URL — the machine-readable
    // statement that BCHNostr is not the host.
    ["origin", "youtube", "<external-id>", "https://youtu.be/…"],
    ["r", "https://youtu.be/…"],            // plain link, for link-only clients
    ["t", "bch-video"],                     // relay-indexable discovery tag (required)
    ["t", "bch-vid-cat-tutorial"],          // category, `bch-vid-cat-` prefix
    ["duration", "615"],                    // seconds, when known
    ["alt", "Video: How Bitcoin Cash scales"]
  ],
  "content": "<plain-text description, sanitized>"
}
```

The **`["t","bch-video"]`** discovery tag is what makes an event a BCHNostr
video: a random NIP-71 event from elsewhere on the network is **not** silently
absorbed into BCHNostr's feeds. Media URL is read in order of preference —
`imeta url` → `origin` original URL → plain `r` — and an event with **no usable
URL is dropped** (`parseVideo` returns null): there is nothing to watch.

**Categories** ride the `t` tag with a `bch-vid-cat-` prefix so relays index
them and `#t` filters work server-side without colliding with free-form
hashtags. The canonical list is `VIDEO_CATEGORIES` in `src/lib/video.ts`.

**Removal** publishes a new 34235 with the same `d` tag carrying only
`["d", …]` and `["alt","Video removed"]` — i.e. **no `bch-video` tag**, so
`isActiveVideo` treats it as retired while the discussion thread survives.
Emptiness alone is never the retirement signal (a video may legitimately have no
description); the **missing discovery tag** is.

### Video coordinates, comments and reactions

A video is addressed by the NIP-71 coordinate `34235:<pubkey>:<d>`
(`videoCoordinate` / `parseVideoCoordinate`). Everything that references a video
uses it:

- **Discussion** — NIP-22 kind `1111` rooted on the coordinate (`A`/`a` = the
  video coordinate, plus a `p` tag for the creator). Portable: any NIP-22 client
  addresses the same thread, and no video bytes are duplicated onto Nostr.
- **Reactions** — NIP-25 kind `7` carrying the same `a` tag.
- **Tips** — kind `9735` receipts (`TIP_RECEIPT_KIND`) `a`-tagged to the
  coordinate when the tip was sent from a video page, reusing the app's BCH tip
  rails. As everywhere, a receipt is **social proof of an on-chain payment, not
  settlement** — forgeable, used only for display and ranking, never gated on.

### Faucet / loyalty rewards — tip receipts are NOT proof of payment

The faucet (`bchnostr/faucet-claim`) and loyalty rewards (`bchnostr/loyalty-claim-v2`)
grant BCH based on a user's *tip count*, derived from their own kind `9735`
`bch-tip` receipts. **A tip receipt is self-published, self-signed JSON** — a
user can mint one with any `amount` and recipient without ever sending BCH, so
the raw receipt count is **not** a trustworthy basis for a payout.

Two defenses (see `src/lib/tipVerify.ts`, `src/lib/paymentAudit.ts`):

- **Client-side gate.** A tip only counts toward eligibility when its receipt
  carries a real on-chain `txid` (genuine tips from `BCHTipButton` always do).
  This blocks the laziest farming (txid-less fabricated receipts).
- **Operator on-chain verification (advisory).** The payout screen can look up
  a claimant's `bch-tip` receipts and confirm each `txid` against the BCH chain.
  Because real tips are frequently **split** between the recipient's *personal*
  and *community-wallet* addresses (plus a platform-fee output), a tip counts as
  confirmed when its txid pays **either** known address. Anything not positively
  confirmed — recipient address unresolvable, split outputs untraceable, or an
  explorer unreachable — is shown as *unconfirmed*/*unchecked*, **never** as
  fraud. The screen reports the raw receipt count so "0 receipts found" (which
  can simply mean old/unsynced tips) is never confused with "receipts that
  failed". Only receipts that carry **no txid at all** are treated as a strong
  fabrication signal, and even then the tool merely INFORMS — it never blocks a
  real person automatically. See `looksFabricated` in `src/lib/tipVerify.ts`.

Payout itself is always **operator-initiated and confirmation-gated** — the
"Mass Payout" button broadcasts one real multi-output BCH transaction only after
an explicit confirm step. Nothing is ever paid automatically.

**Payout receipts.** The operator paid-claims ledger (`bchnostr/paid-claims-v2`,
NIP-44-encrypted to the operator) stores, per claim, a `{ txid, address, sats,
paidAt }` receipt — the on-chain proof of payment and, crucially, the **exact
address** it was sent to (which may differ from the claimant's *current* address
if they changed it after claiming). A batch is only recorded as paid when the
broadcast returns a txid, so a silent broadcast failure is never mis-recorded as
"paid". Each claim row can confirm its recorded txid against the chain
(`verifyTxPaysAddress`) and links to the explorer; a claim marked paid with **no
receipt on record** is flagged as a possible silent failure to re-pay.

### Kind 30005 — Video playlist (NIP-51 curation set)

An **ordered list of references** to videos — never a copy of any media.
Removing a video from a playlist doesn't touch the video, and a referenced video
is resolved with its own author filter (below).

```jsonc
{
  "kind": 30005,
  "tags": [
    ["d", "<slug>-<shortHash>"],
    ["t", "bch-video-playlist"],            // relay-indexable discovery tag
    ["title", "BCH onboarding series"],
    ["image", "https://…/cover.jpg"],       // optional
    ["description", "…"],                   // optional
    ["a", "34235:<pubkey>:<d>"],            // video refs, IN ORDER
    ["a", "34235:<pubkey>:<d>"],
    ["alt", "A BCHNostr video playlist"]
  ],
  "content": ""
}
```

The `a` tags carry the addressable video coordinates **in editorial order**, and
`usePlaylist` preserves that order on render. A retired playlist has no `a` tags
and is dropped from listings rather than shown as an empty shell.

### Kind 30078 — Video promotion (`t = bch-video-boost`)

Reuses the existing boost auction rather than adding an advertising engine: the
same name-your-price bidding, the same **6-hour** window (`VIDEO_BOOST_DURATION`,
`VIDEO_BOOST_MIN_BID_USD = $0.25`), the same platform wallet
(`PLATFORM_FEE_ADDRESS`), and the same **publish-then-pay** ordering so a denied
signature or a failed relay costs the user nothing. The `d` tag is
`bchnostr/video-boost/<video-pubkey>/<video-d>` (with the literal `channel` in
place of `<video-d>` when the whole channel is promoted) so re-promoting a
target replaces rather than stacks. `content` is JSON:

```jsonc
{
  "videoPubkey": "<creator-pubkey>",
  "videoDTag": "<video-d>",        // "" promotes the whole channel
  "priceSats": 25000,
  "expiresAt": 1710000000,
  "boostedBy": "<payer-pubkey>",
  "bidUsd": 1.00,
  "txid": "<bch-txid>",            // optional
  "sponsored": false               // true → 📢 Sponsored label (professional profile), never a ranking change
}
```

As with every other boost, a boost **event proves nothing about payment** — it
is self-signed and published before the BCH moves. `expiresAt` is **clamped to
`created_at + 6h` on read** so a fabricated expiry cannot buy a permanent slot,
and a boost is attributed to its **signer**, never to whoever the payload names.
Promoted videos sit in their own labelled row **above** the organic feed and are
**removed from it**, so a paid slot is never dressed up as a recommendation, and
they are not allowed to hijack an explicit search or a specific rail choice.

### Discovery ranking (transparent, device-local)

Every rail on `/videos` is built from signals a viewer can inspect — their own
Nostr follows, their own click history (device-local), and public Nostr
engagement. There is no model, no server-side profile, and nothing leaves the
browser; the UI exposes a "How this is ranked" explainer stating the formula.

- **Recommended** — follows → category interests (counted in this browser only)
  → recency → *unique-participant* engagement → creator follower breadth.
  Already-watched videos are pushed down and no creator may take more than three
  slots.
- **Trending** — unique engagement (tips, replies, reactions from *different*
  people) over ~two weeks with recency decay, capped per creator. Deliberately
  **not** ranked by raw view count: BCHNostr cannot verify plays that happen on
  someone else's platform, and a raw count rewards whoever can generate the most
  requests.
- **Following / BCH / New Creators / Popular / Latest** — plain filters over the
  same directory.

**External view counts** (`externalViews`) would only ever be a number the
provider itself reports, but no provider BCHNostr supports publishes a
trustworthy count over oEmbed, so the field stays `0` and the UI shows no
external view number. BCHNostr never invents a view count and never presents its
own local `bchnostr:video-stats` tallies as an external count.

### Trust boundaries

Kinds 34235 and 30005 are **addressable and user-owned**, so a `d` tag proves
nothing — anyone may publish `d = <anything>`:

- Every read of a **specific** video or playlist filters by `authors` (derived
  from the coordinate), so a playlist can never cause someone else's `d` tag to
  be attributed to the wrong creator.
- The **unfiltered directory** query is public UGC (no author filter needed) but
  attributes each event to its own signer and re-parses it, and de-duplicates on
  `(author, d)` with the newest event winning.
- Boosts are attributed to their **signer**, never to the payload.

### Kind 30078 — Creator channel verification (`t = bch-creator-verify`)

Anyone may post a link to a **public** video they didn't make — BCHNostr embeds,
never hosts, so that is intentional. But a viewer can't tell "this is the
creator" from "someone shared this". Verification closes that gap **without**
adding friction to posting: labels are derived automatically at render time
(`useVideoVerification`), and a creator proves channel control **once per
channel**, never per video. See `src/lib/creatorVerify.ts`.

The proof is a classic control challenge, the same shape as NIP-05 domain
verification. The app hands the creator a token derived from their npub —
`bchnostr-verify:<npub>` — which they paste into the description of **one of
their own** videos. BCHNostr reads it back through the shared read-only CORS
proxy and, on a match, publishes a signed per-channel event. **Two platforms
are supported** (`verifyPlatformForProvider`):

- **YouTube** — channel identity from oEmbed `author_url`; the token is
  substring-matched in the watch-page HTML (oEmbed omits the description).
- **Odysee** — channel identity **and** description come together from the LBRY
  SDK `resolve` proxy (`api.na-backend.odysee.com/api/v1/proxy?m=resolve`). The
  claim must be validly signed by a channel (`is_channel_signature_valid`), and
  identity binds to the channel's **full 40-hex claim id**, not its `@handle`
  (see the trust note below).

```jsonc
{
  "kind": 30078,
  "tags": [
    ["d", "bchnostr/creator-verify/<platform>/<channel>"], // one per (user, platform, channel)
    ["t", "bch-creator-verify"],                            // relay-indexable discovery tag
    ["t", "bch-verify-youtube"],                            // or bch-verify-odysee
    ["channel", "<normalized channel key>"],                // see normalization below
    ["platform", "youtube"],                                // or "odysee"
    ["alt", "Verified YouTube creator on BCHNostr"]
  ],
  "content": "{\"platform\":\"youtube\",\"channel\":\"<channel>\"}"
}
```

The channel identity is normalized per platform (`normalizeChannelFor`) so it is
stable and safe in both a `d` tag and an `#a`/`#t` filter:

- **YouTube** — a lowercased `@handle`, or a case-sensitive `UC…` id.
- **Odysee** — `@name#<40-hex-claim-id>` (`odyseeChannelKey`), lowercased. The
  claim id is the trust binding.

**Empty content is a retraction**: `parseCreatorVerify` drops it, so a creator
removes a verification by republishing the same `d` tag with no content.

Labels are derived per video (`useVideoVerification`): a video whose channel the
poster verified shows **"Verified creator"**; any other video on a verifiable
platform shows a soft **"Shared"** tag; videos on non-verifiable providers
(PeerTube, Nostr media, direct files) or not-yet-resolved ones show nothing. The
video→channel link is resolved lazily (`resolveVideoChannel`) and cached per
`(provider, id)` in `localStorage` (`bchnostr:vid-channel:<key>`), so a feed
costs at most one lookup per distinct video — **and zero lookups when the creator
has no verifications on that platform**, since the answer is already "Shared".

**Trust boundary.** A verification event is a signed **claim by the poster about
their own channel**. It is only meaningful for videos posted by that same
pubkey: a badge from event author A can never vouch for a video by author B.
Every read is therefore **author-filtered** — `useCreatorVerifications` scopes
its query to the video's own author. The channel-control fetch is best-effort
and read-only; it never touches the user's account on any platform and never
blocks posting.

**Why the Odysee claim id, not the `@handle`.** Odysee (LBRY) lets two different
accounts register the same channel display name (`@veritasium`) with different
claim ids — the name alone is not identity. Binding to the `@handle` would let a
squatter who registers a duplicate name match a legitimate creator's videos. So
Odysee verification binds to the channel's full claim id and requires the video's
own channel signature to be valid; the human-readable `@name` is kept only for
display (`displayChannel`), never for comparison.

### Tip gating — only verified creators earn tips

Verification is not merely a badge: it **gates who can receive tips on a video**,
so nobody farms BCH off a video they merely re-posted. The single source of truth
is `videoTipEligibility(provider, label)` in `src/lib/creatorVerify.ts`, consulted
everywhere through the `useVideoTipEligibility` hook and rendered by the one
`VideoTipControl` component (feed cards, channel grid, watch page all share it):

| Provider | Tip eligibility |
| --- | --- |
| **YouTube / Odysee** | `eligible` **only** when the poster verified they control the channel (`label === 'verified'`). An unverified/`'shared'` video is `unverified` — the tip button is replaced by a disabled "Tips disabled" tag. While the channel is still resolving the state is `checking` (a neutral placeholder, never a false "tippable"). |
| **Nostr-native upload** (`nostrmedia`, Blossom / NIP-96) | Always `eligible` — the blob is published under the poster's own key, so they are provably the creator; there is no external channel to freeload from. |
| **PeerTube / direct file / external** | `eligible` — no control challenge exists for these yet, so blocking would punish genuine self-hosting creators with no way to prove themselves. This is the single lever to tighten if those providers gain verification later. |

When a video is `unverified`, its **owner** sees a "Verify to earn tips" shortcut
(opening `VerifyChannelModal`) in place of the disabled tag, so unlocking tips is
one tap away. The gate is UI-level (it decides whether a tip *control* is shown);
tips themselves remain ordinary on-chain BCH payments, and the direct
**channel-level** tip on a creator's channel page is a tip to the creator, not to
any one shared video, so it is never gated.

### Watch history and views (device-local)

"Continue watching" (`bchnostr:video-history`), the local page-view / play-click
counters (`bchnostr:video-stats`) and the recommender's category-interest tally
(`bchnostr:video-interests`) all live only in `localStorage`. There is no server
copy, no watch positions, and no personal data beyond "you opened this" — one
button erases it, and `useWatchHistoryState` syncs across tabs via the `storage`
event. Cached strings (titles, thumbnail URLs) are **re-sanitized on read**,
since `localStorage` is writable by any script that ever ran on this origin.

### Performance

`/videos` mounts **no player anywhere** — every card is an image, the grid pages
in via `IntersectionObserver`, and engagement is fetched in **one batched query
per signal type** keyed on coordinates rather than N queries per video (the `#a`
batch is capped so relays don't refuse an over-long filter). Each video route
sits behind its own page-level `ErrorBoundary`, so a broken external embed can
only ever break its own page.

---

## BCH Missions v0.1.0

**Status:** Draft / provisional custom kinds.
**Model:** open, Nostr-native merchant-funded referral & reward protocol, settled in Bitcoin Cash.
**Non-custodial:** no central server, no escrow, no custodial balance, no platform key.

BCH Missions lets merchants publish reward campaigns, participants refer others, and
merchants pay participants **directly** in BCH. Every record is a **signed Nostr event**, so
any client can read, write, and verify it. This section is self-contained: an independent
client needs only this spec plus NIP-01, NIP-19, NIP-40, NIP-44 and NIP-59.

### Terminology

- **Merchant** — the pubkey funding a campaign. SHOULD also own a kind-30499 business profile,
  but consumers MAY accept any pubkey as merchant for events it authored.
- **Participant / referrer** — the pubkey that refers others and claims rewards.
- **Customer** — the person who makes the qualifying purchase from the merchant. MAY or MAY NOT
  be a Nostr user; the protocol does not require a customer key.
- **Committed budget** — a merchant's *stated* spending intent. **NOT escrow.** No funds are
  locked, held, or guaranteed. Nostr cannot enforce it.
- **Merchant authorization** — a merchant's signed assertion that something is true per their
  own records (referral eligibility, attribution, that a purchase occurred). Trust in the
  merchant, **not** independent proof.
- **Independent payment verification** — the consuming client itself confirms, from a documented
  BCH data source, that a specific transaction output exists on-chain with the expected
  destination and amount. Proves **a payment output exists**; does **NOT** prove the purchase
  qualifies, who sent it, or that it is attributable to a referral.

### Units & encoding (normative)

- Fiat: decimal strings (`"10.00"`) with explicit `currency` (ISO 4217, default `"USD"`). Never floats.
- BCH: **integer satoshis** as strings (`"15000"`). Never BCH-decimal, never floats.
- **Rewards are fiat-denominated.** Satoshi amounts are computed at payout time per §12 and
  recorded on the payout event. Campaigns carry **no fixed `reward_sat`**.
- Authoritative structured records live in each event's **`content`** JSON, beginning with
  `"v":"0.1.0"`. **Tags are for discovery, relay-side filtering, and references only.**
- Timestamps in `content` are Unix seconds (integers).
- `output_index` values are non-negative integers (transaction `vout`).

### Event kinds (provisional — verified no collision against the nostr-protocol registry)

| Kind    | Name                         | Class       | Author            |
| ------- | ---------------------------- | ----------- | ----------------- |
| `38801` | Campaign (current state)     | Addressable | Merchant          |
| `8808`  | Campaign revision (history)  | Regular     | Merchant          |
| `8809`  | Campaign completion          | Regular     | Merchant          |
| `8800`  | Referral                     | Regular     | Participant       |
| `8801`  | Conversion                   | Regular     | Merchant          |
| `8802`  | Reward claim                 | Regular     | Participant       |
| `8803`  | Payout broadcast             | Regular     | Merchant          |
| `8804`  | Dispute                      | Regular     | Merchant/particip.|
| `8805`  | Dispute resolution           | Regular     | Counterparty      |
| `8806`  | Reversal                     | Regular     | Merchant          |
| `8807`  | Budget reservation (advisory)| Regular     | Merchant          |

`38801` is **addressable**: only the newest event per `(author, d)` is current state and relays
are **not** required to retain superseded versions. All `88xx` kinds are **regular/append-only**
and are the durable record. **Deduplicate strictly by event `id`.**

### 1. Campaign — kind 38801 (addressable)

v0.1.0 supports **purchase-based campaigns only** (`"action":"purchase"`). Consumers MUST ignore
campaigns whose `action` they do not support.

Tags:

```
["d", "<campaign-id>"]
["t", "bch-missions"]                        // discovery
["s", "active"]                              // single-letter status tag for relay filtering
["business", "30499:<merchant-pubkey>:<d>"]  // OPTIONAL
["expiration", "<unix>"]                     // OPTIONAL, NIP-40
```

`content` (authoritative) — the "campaign state snapshot" fields referenced by §2:

```json
{
  "v": "0.1.0",
  "action": "purchase",
  "status": "active",
  "revision": 0,
  "latest_revision_id": "<event-id-of-the-8808-at-this-revision>",
  "title": "string",
  "description": "string",
  "reward": { "currency": "USD", "amount": "10.00" },
  "budget": { "currency": "USD", "amount": "500.00", "note": "committed, not escrowed" },
  "verify": "auto" | "manual" | "hybrid",
  "payment_target": { "address": "<bch-cashaddr>", "min_amount_sat": "<integer-sat-string>" },
  "rate_policy": { "quote_ttl_sec": 300 },
  "terms": "string"
}
```

- `status` authoritative (`"active" | "paused" | "completed"`); the `["s", ...]` tag mirrors it,
  `content.status` wins on mismatch.
- `revision` is the current revision number, **0-based** (see §2/§3). Revision 0 is the original
  campaign state.
- `latest_revision_id` references the `8808` event whose snapshot equals this state. It is
  **never null** in v0.1.0: an immutable `8808` is published at creation for revision 0 (§2), so
  the current `38801` always points at a durable snapshot.
- Snapshot fields reproduced in every `8808.snapshot` (§2) are exactly: `action, status, title,
  description, reward, budget, verify, payment_target, rate_policy, terms`. (`revision` and
  `latest_revision_id` are chain metadata, not snapshot fields.)

### 2. Campaign revision — kind 8808 (regular, append-only history)

The `38801` holds current state in a **replaceable** event that relays MAY discard once
superseded. The `8808` chain is the **durable, immutable** history. **Every revision, including
the original revision 0, has its own `8808` snapshot**, so any client can reconstruct the
complete campaign state at any revision **without guessing and without depending on a replaceable
event being retained**.

Tags:

```
["a", "38801:<merchant>:<campaign-d>"]       // campaign coordinate
["e", "<previous-8808-event-id>"]            // preceding revision; ABSENT iff revision == 0
["p", "<merchant-pubkey>"]
```

`content`:

```json
{
  "v": "0.1.0",
  "revision": 1,
  "prev_revision_id": "<previous-8808-event-id-or-null>",
  "changed": ["reward", "status"],
  "note": "human-readable reason",
  "snapshot": {
    "action": "purchase",
    "status": "active",
    "title": "string",
    "description": "string",
    "reward": { "currency": "USD", "amount": "10.00" },
    "budget": { "currency": "USD", "amount": "500.00", "note": "committed, not escrowed" },
    "verify": "auto" | "manual" | "hybrid",
    "payment_target": { "address": "<bch-cashaddr>", "min_amount_sat": "<integer-sat-string>" },
    "rate_policy": { "quote_ttl_sec": 300 },
    "terms": "string"
  }
}
```

Rules:

- `snapshot` is a complete copy of all snapshot fields as of this revision. `changed` is
  advisory/human-facing only; clients MUST derive historical state from `snapshot`.
- **Revision 0 (creation):** at campaign creation the merchant publishes BOTH (a) the initial
  `38801` with `revision: 0`, and (b) an `8808` with `revision: 0`, `prev_revision_id: null`, no
  `e` tag, `changed: []`, and the creation `snapshot`. The `38801.latest_revision_id` MUST equal
  this creation `8808`'s event id. Revision 0 is thereby permanently reconstructable from an
  immutable event, independent of whether the original `38801` is retained by any relay.
- **Revision N ≥ 1:** `revision` MUST be strictly greater than the predecessor's;
  `prev_revision_id` MUST equal the `e` tag and reference the immediately preceding `8808`
  (revision N−1). The republished `38801` MUST carry the same `revision: N` and
  `latest_revision_id` = this `8808`'s id.

**Current-state ↔ snapshot consistency (normative):** a client MUST verify that the current
`38801` snapshot fields are equal under JSON canonicalization to the `snapshot` of the `8808`
referenced by `latest_revision_id`, with matching `revision`. On mismatch the campaign is
**inconsistent**: flag it, prefer the `38801` current state for display, and do not treat the
inconsistent history as authoritative for reward reconstruction (§9 handles the claim-side
consequence).

### 3. Revision linkage & competing branches (normative)

The `8808` chain is singly-linked from revision 0; `38801` names the head via `revision` +
`latest_revision_id`. Clients MUST detect and handle branches (missing events or a
compromised/misused merchant key):

- **Canonical chain:** from `38801.latest_revision_id`, walk backward via `prev_revision_id` to
  `revision: 0` (which has `prev_revision_id: null`).
- **Competing revisions** = two or more `8808` under one campaign coordinate sharing the same
  `prev_revision_id` (fork) or the same `revision` number.
- **Deterministic resolution:** prefer the `8808` that `38801.latest_revision_id` descends from;
  if the head is ambiguous choose by (a) higher `revision`; then (b) later `created_at`; then
  (c) lexicographically greater event `id`. All clients MUST apply the same tiebreak to converge.
- Branches SHOULD be surfaced as a visible "campaign history conflict" warning.
- Off-canonical events are retained but MUST NOT override resolved state.

### 4. Campaign completion — kind 8809 (regular)

```
tags: ["a","38801:<merchant>:<campaign-d>"], ["p","<merchant-pubkey>"]
content: { "v":"0.1.0", "reason": "budget_exhausted"|"ended"|"cancelled" }
```

Mirrors `content.status:"completed"` on `38801`.

### 5. Referral — kind 8800 (regular)

Referral codes MUST be **cryptographically random, unique per `(participant, campaign)`, PII-free**
(RECOMMENDED ≥16 CSPRNG bytes, base32/hex).

```
tags:
  ["a","38801:<merchant>:<campaign-d>"]
  ["p","<merchant-pubkey>"]
  ["r","<referral-code>"]
content: { "v":"0.1.0", "ref":"<referral-code>" }   // PUBLIC, no PII
```

### 6. Conversion — kind 8801 (regular)

Authored by the **merchant**. Asserts a referred purchase occurred and is **eligible**. Two
independent dimensions, never conflated:

**(A) Referral attribution & eligibility — ALWAYS merchant authorization.** Whether a purchase
qualifies and is attributable to this referral is a merchant business judgment via
`content.eligibility.merchant_authorized: true`. Attribution is part of this authorization, not
something the blockchain establishes.

**(B) Incoming customer payment existence — independently verifiable in auto/hybrid.** References
the customer's original on-chain payment to the merchant. Clients verify per §15.2. Proves a
qualifying-sized payment output exists at the merchant's address; does NOT prove who sent it,
referral attribution, or eligibility (those are A).

> **NOT trustless attribution.** Merchant authorization establishes attribution & eligibility;
> blockchain establishes payment existence only. Clients MUST NOT describe a conversion as
> "trustlessly attributed." Privacy: auto/hybrid conversions publicly link the referrer and
> campaign to a specific customer-payment output — see §16.2.

Tags:

```
["a","38801:<merchant>:<campaign-d>"]
["e","<referral-event-id>"]
["p","<referrer-pubkey>"]
["r","<referral-code>"]
["m","auto"|"manual"]            // resolved mode for THIS conversion (§7)
```

`content`:

```json
{
  "v": "0.1.0",
  "mode": "auto" | "manual",
  "eligibility": { "merchant_authorized": true },
  "payment": {                                  // REQUIRED iff mode == "auto"; omitted iff "manual"
    "txid": "<customer-payment-txid>",
    "output_index": 0,
    "amount_sat": "<integer-sat-string>",
    "address": "<bch-cashaddr matching campaign.payment_target.address>"
  }
}
```

A merchant signature alone MUST NEVER be called "independent verification." A `manual` conversion
has merchant-authorized eligibility and no independent payment evidence; clients MUST label it so
and MUST NOT upgrade it to "verified."

### 7. Hybrid verification & per-conversion mode selection (normative)

- `verify:"auto"` → every `8801` MUST be `mode:"auto"`.
- `verify:"manual"` → every `8801` MUST be `mode:"manual"`.
- `verify:"hybrid"` → each `8801` MAY be `auto` or `manual`; merchant selects per conversion via
  `content.mode` (mirrored in `["m",...]`): `auto` when a verifiable on-chain customer payment to
  `payment_target` exists; `manual` for in-store/cash/off-chain.
- Clients MUST reject an `8801` whose `mode` is disallowed by campaign `verify`, whose `["m",...]`
  disagrees with `content.mode`, or which is `auto` without a valid `payment` / `manual` with one.
- In `hybrid`, clients MUST display per-conversion mode.

### 8. Reward claim — kind 8802 (regular, participant-initiated)

```
tags: ["a","38801:<merchant>:<campaign-d>"], ["e","<conversion-event-id>"], ["p","<merchant-pubkey>"]
content: { "v":"0.1.0", "reward_quote": { "currency":"USD", "amount":"10.00" }, "campaign_revision": 3 }
```

The payout BCH address is negotiated privately (§17), never in this public event.

### 9. Claim validation (normative)

A client evaluating an `8802` MUST:

1. Resolve the conversion (`e`): a valid `8801` by the campaign merchant, same campaign `a`, and
   (if `auto`) passing §15.2.
2. Resolve the applicable reward = the campaign `reward` as of `campaign_revision`, recovered from
   that revision's `8808.snapshot` (§2).
3. **If the referenced revision's snapshot cannot be retrieved or fails consistency/branch
   validation (§2/§3):** set the claim evaluation state to **`historical_state_unavailable`** and
   MUST: NOT substitute the current `38801.reward`; NOT auto-approve and NOT auto-reject; require
   historical event recovery (query more relays) or merchant review. A missing historical record
   MUST NOT change anyone's reward entitlement.
4. If the applicable reward IS available, compare `reward_quote` to it:
   - **Match** (equal `currency`, numerically equal decimal `amount`) → well-formed; proceed.
   - **Mismatch** → invalid for automatic processing. MUST NOT authorize any amount, MUST surface
     the discrepancy, MUST NOT show "approved" on the quote alone. The campaign value is
     authoritative; the claimant's quote never overrides it.
5. One eligible conversion → at most one payable reward; duplicate `8802` referencing the same
   conversion MUST be de-duplicated (earliest valid wins).

Evaluation states: `well_formed` · `quote_mismatch` · `historical_state_unavailable` · `invalid`
(fails §18 auth / conversion resolution). Only `well_formed` may proceed to payout.

### 10. Payout broadcast — kind 8803 (regular, immutable)

Records that the merchant broadcast a BCH transaction paying the participant. **A claim, not proof
of payment** until independently verified (§11, §15.1). See §16 for privacy.

```
tags:
  ["e","<reward-claim-event-id>"]
  ["p","<participant-pubkey>"]
  ["a","38801:<merchant>:<campaign-d>"]
  ["txid","<payout-txid>"]
content: {
  "v":"0.1.0",
  "txid":"<payout-txid>",
  "output_index": 0,
  "amount_sat":"<integer-sat-string>",
  "fiat_quote": { "currency":"USD", "amount":"10.00" },
  "rate": { "source":"<documented-source-id>", "bch_fiat":"<decimal-string>", "currency":"USD", "quoted_at":<unix> }
}
```

`output_index` identifies the exact output paying the participant. The destination address is
intentionally NOT a separate field (§16); it is recoverable from the referenced on-chain output
and verified against the privately-agreed address. No `state:"paid"` field — status is derived
(§11). `amount_sat` MUST equal the value computed per §12.

### 11. Payout status — client-derived (no separate event in v0.1.0)

- **`pending`** — an `8803` exists but its identified output is not confirmed to the required depth.
  Clients MUST surface this explicit state.
- **`paid`** — the client has independently verified (§15.1) that `txid:output_index` pays the
  expected destination (privately provided, §17) an amount ≥ `amount_sat` with ≥
  `confirmations_required` confirmations.

**Threshold:** MVP `confirmations_required = 1`, configurable for future versions. A transaction
id alone is never sufficient — the specific output must match destination and amount.

### 12. Exchange rate & satoshi conversion (normative)

- Fiat reward → satoshis **at payout time**, recorded on `8803`.
- `8803.content.rate` MUST record the actual rate (`bch_fiat` = price of 1 BCH in the reward
  `currency`, decimal string), the documented `source`, and `quoted_at`.
- **Deterministic conversion (all clients MUST compute identically):**
  1. Let `reward_fiat` = the applicable reward `amount` (decimal).
  2. Let `bch_fiat` = quoted price of 1 BCH in `currency` (decimal string).
  3. Compute `sats = reward_fiat / bch_fiat × 100_000_000` using exact decimal arithmetic
     (arbitrary-precision decimals, NOT IEEE-754 floats).
  4. Round half-up to the nearest integer satoshi (round half away from zero), yielding a
     non-negative integer. If the result is 0 for a positive reward, clients MUST treat it as an
     error (reward below one satoshi) rather than paying zero.
  5. `amount_sat` on `8803` MUST equal this integer, serialized as a decimal string.
- A quote is valid for `quote_ttl_sec` (default 300s). If it expires before broadcast, the merchant
  MUST re-quote. Clients MUST flag an `8803` whose `quoted_at` is older than the campaign's
  `quote_ttl_sec` (relative to `created_at`) as stale rather than silently accept it.
- Independent verifiers MAY recompute `sats` from the recorded `reward_fiat` and `bch_fiat` and
  MUST obtain the same integer; a discrepancy is a validation failure.

### 13. Dispute / Resolution / Reversal (normative)

**No mandatory arbiter in v0.1.0** — disputes handled directly between merchant and participant.
Extensible: a future version MAY add an optional, explicitly named arbiter pubkey — never an
implicit platform key.

- **`8804` Dispute** — author participant or merchant; `["e","<8803-or-8801>"]`; `content.reason`.
- **`8805` Resolution** — author the counterparty; `content.outcome`.
- **`8806` Reversal** — author merchant; references a prior `8801` and/or `8803`.

**Reversal semantics (precise):** a confirmed BCH transaction cannot be reversed on-chain. An
`8806` is an accounting and/or eligibility correction in the Missions record only. It MUST declare
its type and MUST NOT make an independently confirmed payout appear as though the original
transaction did not occur:

```
tags: ["a","38801:<merchant>:<campaign-d>"], ["e","<prior-8803-or-8801-event-id>"], ["p","<participant-pubkey>"]
content: {
  "v":"0.1.0",
  "reversal_type": "eligibility_correction" | "accounting_correction" | "funds_returned",
  "reason": "string",
  "return_payment": {                 // REQUIRED iff reversal_type == "funds_returned"
    "txid":"<return-txid>", "output_index": 0,
    "amount_sat":"<integer-sat-string>", "address":"<merchant-receiving-address>"
  }
}
```

- **`eligibility_correction`** — the merchant retracts a prior eligibility/attribution assertion.
  Affects future accounting and reputation only; does NOT and cannot undo a confirmed on-chain payout.
- **`accounting_correction`** — fixes a bookkeeping error in the Missions ledger; same constraint.
- **`funds_returned`** — asserts the participant returned funds to the merchant. This is a claim
  about a NEW, separate BCH transaction and MUST include `return_payment`. It MUST NOT be described
  as a "verified return" until a client independently verifies that return transaction's output per
  §15.1. An unverified `funds_returned` is `pending`; a merchant's assertion alone is never proof.
- A prior payout that reached `paid` (§11) **remains `paid`** regardless of any `8806`; clients MUST
  continue to show the original confirmed payout as having occurred, annotated with the reversal,
  rather than hiding or negating it.

### 14. Budget reservation — kind 8807 (advisory only)

```
tags: ["a","38801:<merchant>:<campaign-d>"], ["e","<reward-claim-event-id>"]
content: { "v":"0.1.0", "amount_sat":"<int>", "expires":<unix>, "advisory": true }
```

**Nostr cannot guarantee global budget enforcement or prevent conflicting reservations across
relays and clients.** Best-effort hint only. **Committed funds are not escrowed; a reservation
locks nothing.** UI MUST show it only as "pending allocation."

### 15. BCH transaction verification (normative)

Performed by the consuming client from a documented BCH data source. Three uses share one
output-checking primitive (fetch tx → check output at `output_index` pays expected destination →
check value ≥ required → check ≥ `confirmations_required` confs):

**15.1 Participant payout verification (kind 8803 → `paid`).** Expected destination = the
privately-agreed participant address (§17); required value = `amount_sat`. Also used to verify
`8806` `funds_returned` (destination = merchant address).

**15.2 Incoming customer payment existence (auto/hybrid kind 8801).** Expected destination =
`payment_target.address` (and MUST equal the conversion `payment.address`); required value =
`max(payment.amount_sat, payment_target.min_amount_sat)`. This proves a qualifying-sized payment to
the merchant exists. It does NOT establish who paid, referral attribution, or eligibility — all
merchant authorization (§6A). A conversion is "independently payment-verified" only when 15.2 passes
AND eligibility is merchant-authorized; the two facts are reported separately, never merged into one
"verified"/"trustless" claim.

**Duplicate-payment rule (normative):** within a single campaign (`a`), the same
`(txid, output_index)` MUST NOT substantiate more than one auto/hybrid conversion. On multiple
conversions citing the same `(txid, output_index)` under one campaign, only the earliest valid by
`created_at` (tiebreak smaller event `id`) is payment-verified; others are flagged duplicate-payment
conflicts.

**Limitations (must be surfaced honestly):** enforcement is best-effort over incomplete relay data —
a client lacking an earlier conflicting conversion cannot know a payment was reused; clients with
different event sets may disagree until they converge. The rule prevents reuse of the same output
only; it does not bind any output to a particular customer, and across-campaign reuse is out of
scope. Clients MUST NOT present it as a global guarantee.

**Customer-key caveat:** v0.1.0 does NOT cryptographically bind the on-chain customer payment to a
Nostr identity or to the referral; it verifies a sufficient-sized payment reached the merchant's
declared address. Stronger binding is reserved for a future version. Clients MUST NOT overstate the
guarantee.

### 16. On-chain privacy disclosure (normative)

Publicly verifiable, non-custodial settlement necessarily discloses on-chain links. Clients MUST
disclose both of the following and MUST NOT describe the protocol as private:

**16.1 Payouts (kind 8803).** Publishing `txid` + `output_index`, tagged with the participant `p`
and campaign `a`, makes publicly linkable — even if no `destination` field is present — the
participant pubkey ↔ a specific output (amount; on-chain its address and future spends) ↔
merchant/campaign, plus any chain-analysis derivatives. **Removing `destination` does NOT make the
payment private;** `txid`+`output_index` already reveal the output on-chain. Mitigations: private
address negotiation (§17); single-use addresses per payout (SHOULD); omit `destination` from `8803`;
no PII in public events. Residual, unavoidable: participant pubkey ↔ this specific output. Describe
payouts as "publicly verifiable, with linkage minimized," never as private.

**16.2 Incoming customer payments (auto/hybrid kind 8801).** An auto/hybrid conversion publishes the
customer-payment `txid` + `output_index`, tagged with the referrer `p` and campaign `a`. This
publicly associates the referral (and referrer) with a specific BCH customer-payment output —
exposing the merchant's receiving address, the purchase amount, and, via chain analysis, potentially
the customer's wallet and related activity. Users MUST understand that choosing automatic
verification publicly ties a referral to a specific on-chain transaction. Merchants SHOULD use
per-campaign or rotating receiving addresses to limit clustering; participants/customers who need
stronger unlinkability SHOULD prefer `manual` mode (which publishes no on-chain reference) or
external privacy techniques (out of scope for v0.1.0). Clients MUST present this trade-off before a
participant relies on `auto` verification.

### 17. Privacy (normative)

- Public events MUST NOT contain PII, order contents, or payout addresses.
- Payout address negotiation, order/receipt detail, and in-store proof MUST be exchanged via NIP-44
  inside a NIP-59 gift wrap (kind 1059) between merchant and participant.
- Referral codes MUST be random and PII-free (§5).
- See §16 for residual on-chain linkability (payouts and auto-conversion customer payments).

### 18. Authorization & signature rules (trust boundaries)

- **Merchant-only** (`38801`, `8808`, `8809`, `8801`, `8803`, `8806`): accept only when `pubkey`
  equals the campaign merchant (author of the `38801` referenced by `a`). A `d` tag is NOT a trust
  boundary — validate by `authors`.
- **Participant-only** (`8800`, `8802`): accept only from the participant; the merchant verifies the
  referral `e`/`r` binds to that participant.
- **Disputes** (`8804`): either party. **Resolution** (`8805`): the counterparty.
- All events MUST pass NIP-01 `verifyEvent`; violating events MUST be discarded, never cached as valid.
- **Payouts:** a client MUST obtain explicit user authorization for every payout before
  signing/broadcasting and MUST NOT silently sign using a stored key/WIF.

### 19. State transitions

```
Campaign:  active <-> paused -> completed(8809)
           Creation publishes 38801 (revision 0) AND an immutable 8808 revision 0 (durable
           snapshot). Each edit republishes 38801 at revision N and appends 8808 revision N with a
           FULL snapshot (§2; branches §3). Historical state is always reconstructable from 8808,
           independent of replaceable-event retention.

Reward:    referral(8800)
             -> conversion(8801)   [attribution+eligibility = merchant-authorized ALWAYS;
                                     auto/hybrid also carry independently-verifiable CUSTOMER payment
                                     EXISTENCE (§15.2) — NOT trustless attribution; auto/hybrid
                                     publicly link referral <-> on-chain output (§16.2)]
               -> reward_claim(8802)   [participant-initiated; validated §9:
                                        well_formed | quote_mismatch | historical_state_unavailable | invalid]
                 -> [optional advisory budget_reservation(8807)]
                 -> payout_broadcast(8803)  [immutable; amount_sat per §12]
                     - derived status: pending -> (output verified §15.1) -> paid
                 -> dispute(8804) -> resolution(8805) | reversal(8806; never negates a confirmed payout)
```

Illegal transitions MUST be rejected: claim without valid conversion; broadcast without a
`well_formed` claim; `auto` conversion failing §15.2; `8808` with non-monotonic revision or snapshot
inconsistent with its `38801` (§2); mode disallowed by campaign `verify` (§7); payout whose output
fails §15.1 or whose `amount_sat` disagrees with §12; conversion reusing an in-campaign
`(txid, output_index)` (§15); `funds_returned` reversal lacking verifiable `return_payment`.

### 20. BCHpay.cash

No endpoints are assumed. If no existing integration is present, a documented `PaymentVerifier`
adapter — `verifyPayment(ref) -> { confirmed, txid?, outputIndex?, amountSat? }` — is used, with an
on-chain-indexer implementation now and a BCHpay.cash implementation as a future stub.

### 21. Interoperability notes for independent clients

- Requires only NIP-01, 19, 40, 44, 59 plus this section.
- `38801` addressable (newest-per-`d`, MAY be discarded when superseded); head =
  `revision`/`latest_revision_id`; all `88xx` append-only and durable; dedupe by `id`; resolve
  branches §3; reconstruct ALL historical state (incl. revision 0) from `8808.snapshot` (§2).
- Never trust merchant assertions for payment — verify the specific BCH output yourself (payout
  §15.1; incoming payment §15.2; returned funds §13).
- Attribution & eligibility are always merchant-authorized; blockchain proves payment existence
  only. NOT trustless attribution.
- If a claim's referenced revision snapshot is unavailable → `historical_state_unavailable`; never
  fall back to the current reward (§9).
- Compute payout satoshis deterministically per §12 (exact decimals, round half-up).
- A reversal (§13) never negates a confirmed payout; `funds_returned` requires independent §15.1
  verification of a separate transaction.
- Treat payouts AND auto-conversion customer payments as publicly linkable, not private (§16).
- In `hybrid`, honor per-conversion `mode` (§7).
- Validate `8802.reward_quote` against the campaign reward at the claimed revision (§9).
- Ignore unknown `action` values; v0.1.0 = `purchase` only.
- Rewards fiat-denominated: compute sats at payout, honor the quote TTL, record rate+timestamp.

## Standard NIP support

BCHNostr reuses standard NIPs wherever they fit. The table records what the
client implements in this repository.

| NIP | Support | Where / notes |
| --- | --- | --- |
| NIP-01 | Yes | Events, filters, subscriptions, OK/CLOSE/EOSE handling; `useNostrQuery`, `useNostrPublish`. |
| NIP-02 | Yes | Kind 3 follow lists. |
| NIP-04 | Legacy | Old kind 4 direct messages stay readable in Messages and are marked old kind 4 (NIP-04); WebRTC room signals still use NIP-04. New private messages never send kind 4. |
| NIP-05 | Yes | Local directory verification, signed live grants, directory-only badge (`nip05verify.ts`). Search also resolves decentralized names directly from the browser: Namecoin `.bit`, ENS `.eth` (`nostr` text record and ENSIP-9 coinType 1237), Unstoppable Domains TLDs via UNS ProxyReader, Handshake via `_nostr` and root TXT records, OpenNIC TLDs via DoH, Emercoin/EmerDNS zones via OpenNIC Tier2 DoH, and Solana Name Service `.sol` records via JSON-RPC (`src/lib/decentralizedNames.ts`, `src/lib/decentralized/dnsTxt.ts`, `opennic.ts`, `emercoin.ts`, `sns.ts`). |
| NIP-06 | Yes | WizardConnect `nostr_nip06` accepts `m/44'/1237'/<account>'/0/0` (account 0 default, non-zero accounts optional per wallet) and keeps the key in the wallet. WizardConnect also accepts `nostr_wallet_key` for a dedicated wallet key not derived from the BCH seed, preferred for privacy. `wallet_ready` sessions with non-empty xpub `paths` are rejected; `paths: []` is required. The local WizardConnect signer page (`test-wallet/`) exercises NIP-06, dedicated-key, account-index and xpub-rejection flows in `npm run test:wizardconnect`: Chromium drives pairing, publish of test notes, and relay readback after reload. |
| NIP-07 | Yes | `window.nostr` signer interface for nsec, extensions and business identities. |
| NIP-09 | Yes | Kind 5 deletion requests with e + k tags and addressable a coordinates (`buildDeletionEventTags`); author-verified client filtering in feeds, thread replies and PostCards, wider relay broadcast, and NIP-62 vanish in Security. |
| NIP-10 | Yes | Reply/root `e` tags and thread views. |
| NIP-11 | Yes | Relay Settings fetches NIP-11 documents and shows name, description, supported NIPs, limits, minimum PoW and terms (`nip11.ts`). |
| NIP-13 | Yes | Opt-in composer difficulty (8–16 bits). Mining runs in a Web Worker with progress and a 2 second timeout; the publisher refuses an unmet target. Relay minimum PoW is shown from NIP-11 (`nip13.ts`, `powWorker.ts`). |
| NIP-14 | Yes | Subject tag in post options, shown above note content and copied on inline replies (`nip14.ts`). |
| NIP-17 | Yes | 1:1 private messages in Messages and Exchange trade chat: kind 14 rumor in NIP-59 seal/gift wrap, NIP-44 v2 encryption, kind 10050 DM relay list, and the Paytaca discovery relay; old kind 4 messages stay readable and are marked old kind. Interop vectors and a local relay exchange with OPTN Wallet and Paytaca NIP-17 code pass (`src/lib/nip17.ts`, `src/lib/nip17Relay.ts`). NIP-4E draft compatibility (nostr-protocol/nips PR #1647 and NIP-17 PR #2361): sending resolves a recipient's kind 10044 `n` encryption key with 10-minute cache and falls back to the identity key; receiving accepts an `n` tag on the seal and uses it as the NIP-44 peer while authenticating the rumor against the seal signer; self copies stay on the identity key. Publishing kind 10044, 4454 and 4455 is intentionally deferred until the draft merges. |
| NIP-18 | Yes | Kind 6 / 16 reposts. |
| NIP-19 | Yes | `npub`, `nsec`, `note`, `nevent`, `nprofile`, `naddr` and cashaddr handling through nostr-tools. |
| NIP-21 | Yes | `nostr:` URI references in note content. |
| NIP-22 | Yes | Kind 1111 comments on communities, forums, git roots, videos, podcasts and external ids, via the shared `nip22.ts` builder/parser. |
| NIP-23 | Yes | Kind 30023 long-form articles and drafts. |
| NIP-24 | Yes | Extra kind 0 metadata (`display_name`, `website`, `banner`, `bot`, `birthday`) parsed, built and validated with deprecated `displayName`/`username` stripped; Settings edits the fields while preserving unknown fields, and profiles show the bot badge, safe website link and birthday (`nip24.ts`). |
| NIP-25 | Yes | Kind 7 reactions. |
| NIP-27 | Yes | `nostr:` mentions and event references in notes. |
| NIP-29 | Yes | Relay-hosted groups on a separate `/relay-groups` surface: kind 39000-39005 metadata/admins/members/roles/pins trusted only from the NIP-11 self pubkey, kind 10009 lists, kind 9 chat with `h` and `previous` refs, join/leave 9021/9022, moderation 9000/9001/9002/9005/9007/9008/9009/9010, subgroup trees scoped per relay, membership from newest 9000 vs 9001, naddr+invite links, and admin/friend relay migration warnings (`nip29.ts`, `useRelayGroups.ts`, `RelayGroupsPage.tsx`). Uses one relay-pinned wss socket with signature checks, NIP-42 AUTH/resend and relay OK error surfacing; never converts NIP-72 or MLS data. |
| NIP-30 | Yes | `emoji` tags parsed and `:shortcode:` replaced with custom emoji images in note content (`nip30.ts`). |
| NIP-31 | Yes | Unknown event kinds render a safe fallback card with the `alt` summary and raw content (`nip31.ts`, `UnknownEventCard.tsx`); draft/unrecommended NIP handled as a compatibility fallback. |
| NIP-32 | Yes | Kind 1985 labels and NIP-32 content origin labels. |
| NIP-36 | Yes | Content warning tag in post options, click-to-reveal gate on notes and sensitive preview markers (`nip36.ts`). |
| NIP-37 | Yes | Kind 31234 draft wraps, kind 1234 checkpoints and kind 10013 private relay lists; composer can save an encrypted draft to relays (`nip37.ts`). |
| NIP-38 | Yes | User statuses (kind 30315) with `d` types general/music/other, `r` links, expiration and NIP-30 emoji passthrough; status editor and clear in Settings, and batched cached status pills on profiles, feed cards and thread replies (`nip38.ts`, `ProfileStatusEditor.tsx`). |
| NIP-39 | Yes | Kind 10011 linked accounts (`i` tags, extra cells and unknown tags preserved) for GitHub, Twitter, Mastodon, Telegram, Bluesky and Discord; proof URLs and verification text, bounded cached GitHub gist checks plus best-effort Bluesky/Mastodon checks, others shown unverified/unsupported; editor in Settings and display card on profiles (`nip39.ts`). |
| NIP-40 | Yes | `expiration` tags for expiring ad/boost events. |
| NIP-42 | Yes | Relay AUTH challenges (kind 22242) are signed and answered; auth-required publish and REQ flows resend after AUTH completes (`relayAuth.ts`, relay pool, publish sockets and MLS pool). |
| NIP-43 | Yes | Relay-authored role (33534), membership (13534/28935), add/remove (8000/8001) parsing with NIP-11 self verification; join claim (28934) and leave (28936) templates; `/relay-access` panel reads roles/members and sends requests only when the relay advertises NIP-43 (`nip43.ts`, `RelayAccessPage.tsx`). |
| NIP-44 | Yes | Versioned encrypted payloads through the active signer. |
| NIP-45 | Yes | `COUNT` transport with approximate counts and HyperLogLog parsing, merging and offset helpers; follower totals use relay COUNT when available (`nip45.ts`, `nip45Client.ts`, `useNostrCount.ts`). |
| NIP-46 | Yes | Bunker remote signer login and session signer. |
| NIP-48 | Yes | `proxy` tag parser maps ActivityPub, web, AT Protocol (Bluesky post link) and RSS bridged sources to safe external links; compact bridged badge on post headers (`nip48.ts`). |
| NIP-49 | Yes | `ncryptsec` export in Your Keys with NFKC password normalization and selectable scrypt cost 16–18 (`nip49.ts`). |
| NIP-50 | Yes | Full-text profile and post search over NIP-50 relays. |
| NIP-51 | Yes | Kind 10000 mute list, 10003 bookmarks, 30005 playlists. |
| NIP-52 | Yes | Calendar date/time events (31922/31923) and RSVPs (31925). |
| NIP-53 | Yes | Live streams (30311), legacy live chat (1311, still read), rooms (30312) and presence (10312); new chat messages use NIP-C7 kind 9. |
| NIP-55 | Yes | Amber signing callbacks and Android signer flow. |
| NIP-56 | Partial | Kind 1984 reports for operator moderation; community flags use the app's 7687 flags. |
| NIP-57 | Partial | Kind 9735 receipts used for BCH tips/pledges; Lightning zaps are not offered. |
| NIP-58 | Yes | Kind 8 / 30009 badge awards and definitions. |
| NIP-59 | Yes | Gift wrap (kind 13 seal, 1059 wrap) for private messages, MLS welcomes and private MLS group events. |
| NIP-5A | Yes | Nsites: kind 15128 root / 35128 named / 5128 snapshot manifests with strict path tags, aggregate hash, lineage/source/app/server validation, base36 canonical subdomain URLs and path resolution (`nip5A.ts`). Settings > Media shows the user's validated manifests read-only with link/copy; `scripts/nsite-manifest.mjs` builds manifest JSON from `dist/` and `.nsite/config.json`. Blobs are only referenced with hash verification helpers; no arbitrary blob fetch. |
| NIP-62 | Yes | Kind 62 request to vanish in Security, with global `ALL_RELAYS` broadcast or selected relay targets and confirmation (`nip62.ts`). |
| NIP-64 | Yes | Chess PGN events (kind 64) published from `/chess` and rendered by `ChessPgnCard` (`nip64.ts`). |
| NIP-65 | Yes | Kind 10002 relay list read/write configuration. |
| NIP-66 | Yes | Relay liveness: kind 30166 discovery and 10166 monitor announcements parsed with URL normalization, repeated N/R/t/k tags, RTT validation, optional NIP-11 content, per-monitor freshness, consensus/single-source warnings and mass-down guard (`nip66.ts`, `RelayLiveness.tsx`). Relay Settings shows monitor age/RTT/network/type/NIPs/requirements; absence never changes relay connectivity or enabled lists, and no untrusted relay URLs are contacted. |
| NIP-67 | Yes | EOSE completeness hints (`finish`, `more`, `auth`) parsed in the relay query hook; `hasMore` is exposed and unknown hints are ignored (`nip67.ts`). |
| NIP-68 | Yes | Picture-first kind 20 composer option with validated image MIME types and `imeta` tags (`nip68.ts`). |
| NIP-69 | Yes | Exchange mirrors P2P orders as kind 38383 peer-to-peer order events (`nip69.ts`). |
| NIP-70 | Yes | Protected `["-"]` tag in post options. Publishing answers relay AUTH before resend, and reposts of protected events do not embed the event JSON (`nip70.ts`). |
| NIP-71 | Yes | Addressable video events (34235 / 34236). |
| NIP-72 | Yes | Kind 34550 communities and kind 4550 approvals/removals. |
| NIP-73 | Yes | External content ids for podcasts, videos and merchant campaigns. |
| NIP-77 | Yes | Negentropy v1 sync helpers (`negentropy.ts`, `nip77.ts`): in-memory set reconciliation and `NEG-OPEN`/`NEG-MSG`/`NEG-CLOSE` relay sync. |
| NIP-78 | Yes | Kind 30078 application data (feature keys listed above), plus the best-effort legacy Paytaca MLS envelope and `paytaca:mls-key-package` lookup. Relays following the 2026-09 NIP-78 AUTH rule may serve 30078 only to the author; native chat and MLS use dedicated kinds. |
| NIP-82 | Yes | Software application, release, asset, curation set, certificate identity proof and app relay list templates (`nip82.ts`). |
| NIP-84 | Yes | Highlight action on posts (kind 9802) and `HighlightCard` rendering with source, author and comment metadata (`nip84.ts`). |
| NIP-85 | Yes | Trusted assertions (30382/30383/30384/30385) and provider lists (kind 10040) including NIP-44 private entries (`nip85.ts`). |
| NIP-86 | Yes | Relay management JSON-RPC client with NIP-98 kind 27235 auth and required payload hash; typed list parsers and `/relay-access` tool to load `supportedmethods` and call relay management methods (`nip86.ts`, `RelayAccessPage.tsx`). |
| NIP-88 | Yes | Polls (1068) and votes (1018). |
| NIP-89 | Yes | `client` tag on authored content events. |
| NIP-92 | Yes | `imeta` media attachments. |
| NIP-94 | Yes | Kind 1063 file metadata. |
| NIP-96 | Yes | HTTP file storage upload flow (kept beside Blossom). |
| NIP-98 | Yes | Kind 27235 HTTP auth for uploads. |
| NIP-99 | Yes | Kind 30402 classified listings. |
| NIP-A0 | Yes | Voice messages (kind 1222 root, 1244 NIP-22 reply) in the composer, up to 60 seconds with a direct audio URL (`nipA0.ts`). |
| NIP-A3 | Yes | Payment targets (kind 10133 `payto` tags) published on profile save alongside the app's existing address fields (`nipA3.ts`). |
| NIP-A4 | Yes | Public messages (kind 24) composer option with recipient `p` tags and no `e` tags (`nipA4.ts`). |
| NIP-B0 | Yes | Web bookmarks (kind 39701) in the Web tab of Bookmarks: `d` URI normalization stripping `https://` while keeping `http://`, title/description/published_at/`t` tags, safe href reconstruction, coordinate address helper and kind 5 deletion by coordinate (`nipB0.ts`, `useWebBookmarks.ts`). Only http(s) links are accepted; existing kind 10003 Posts tab is unchanged. |
| NIP-B7 | Yes | Blossom uploads and blob URLs (BUD-02 kind 24242 auth). |
| NIP-BE | Yes | Nostr BLE communications protocol codec: DEFLATE compression, indexed batch framing, chunk reassembly, device UUID role assignment, NIP-77 NEG-OPEN helper, serialized BLE channel and Web Bluetooth GATT client connector; `/ble` page with connect, send and local loopback test (`nipBE.ts`, `BlePage.tsx`). Draft/unrecommended NIP. Browser can only act as GATT client. |
| NIP-C0 | Yes | Code snippet events (kind 1337) composer option and `CodeSnippetCard` rendering of language, file and dependency metadata (`nipC0.ts`). |
| NIP-7D | Yes | Forum threads use kind 11 with a bounded required `title` and flat NIP-22 kind 1111 replies (`/forums`, `ForumsPage.tsx`, `nip22.ts`). |
| NIP-34 | Yes | Git repository announcements (30617), state/refs (30618), patches (1617, ≤ 60 KiB), PRs (1618), PR updates (1619), issues (1621), statuses (1630–1633 with author/maintainer and revision resolution), grasp lists (10317), and `nostr://` clone URL helpers (`/git`, `/git/:owner/:dTag`, `nip34.ts`). Replies use NIP-22 comments. |
| NIP-35 | Yes | Torrent index kind 2003 parsed/built with magnet links, files, trackers, tags and external ids; kind 2004 comments; `/torrents` page with create form, `TorrentCard` in notes and comments (`nip35.ts`, `TorrentsPage.tsx`). |
| NIP-54 | Yes | Wiki articles (30818, normalized `d`, title/summary, fork/defer markers), redirects (30819, loop-safe resolution), merge requests (818 with destination author ± reactions), and a safe React-only Djot subset renderer (`/wiki`, `/wiki/:dTag`, `/wiki/u/:pubkey/:dTag`, `nip54.ts`, `djot.ts`, `DjotContent.tsx`). |
| NIP-CD | Yes | Slash command definitions (31992) with argument/scopes validation, installed list (10992), scope matching, index-0 invocation and typed argument parsing, cached hook, chips in `NoteContent`, directory/tester page (`/commands`, `nipCD.ts`, `useSlashCommands.ts`, `CommandsPage.tsx`). Parsing/display only; commands are never executed. |
| NIP-C7 | Yes | Live chat publishes kind 9; replies quote the parent with a `q` tag and a `nostr:nevent` reference. Legacy kind 1311 messages stay readable (`streamCredentials.ts`, `LiveChatPanel.tsx`, `SuperChatModal.tsx`). |
| NIP-CC | Yes | Geocaching listing (37516), found log (7516), verification (7517), comment log (1111) and curation list (37517) parsing/building with geohash encode/decode and embedded verification checks; `/geocaches` page with create, map link, found/verified logs, DNF/note logs and trails (`nipCC.ts`, `GeocachesPage.tsx`). |
| NIP-F4 | Yes | Podcasts: kind 10154 show, kind 10064 authored shows, kind 54 episodes and kind 10054 favorites. Creator Studio mirrors show metadata and favorites, and discovery reads standard events alongside the legacy kind 30078 show (`nipF4.ts`, `usePodcast.ts`, `PodcastSetup.tsx`). |
| NIP-EE / Marmot | Yes | Open and private MLS groups in `/groups`: ts-mls Marmot engine from OPTN Wallet, key packages (443 / 30443), gift-wrapped welcomes (444), kind 445 group events for open groups, gift-wrapped kind 445 rumors to each member for private groups (capped at 8 members), unsigned kind 9 payloads with the NIP-01 id (inbound kind 15 payloads are parsed), OPTN 0xF2F1 account-identity proof generation (raw-key signers) and peer verification, current Paytaca NIP-44 exporter kind 445 and Paytaca text credentials, plus the legacy Paytaca kind 30078 envelope (30117/30118/30119) and both `paytaca:mls-key-package` / `paytaca:mls-kp` key package forms as best effort (`src/lib/mls/engine.ts`, `identityProof.ts`). Marmot v2 adds the 0x8009 account-identity proof v2, hybrid 0x8011 ML-DSA-44 proof v3, 0x8014 MLKEM768-X25519 welcome-wrap keys, kind 442 HPKE post-quantum welcome rumour + NIP-59 wrap, 0x8004 routing component decode/encode, deterministic secondary suite slots and app-data-dictionary helpers. Engine selection uses 30443-only slots for v2, persists wrap keys, publishes/ingests kind 442 welcomes, requests the 0x8004 routing group context from `/groups`, and separates key-package, inbox and group relay pools (`marmotV2.ts`, `marmotV2.test.ts`, `marmotV2Engine.test.ts`). Interop vectors and local relay tests with OPTN and Paytaca code pass. NIP-EE is marked unrecommended in favor of the adopted Marmot profile. |

### Rust core and browser test

- `rust/chat_core` is the bounded Marmot/NIP-EE chat state core: hex and
  size validation (64 KiB content, 300 s future skew, 90-day age), dedupe by
  event id, author-scoped kind 1009 edits, reactions keyed by target with a
  256 cap, 512-message history eviction, thread lookup, kind 445 `h` /
  `expiration` tag cardinality and kind 30443 slot validation, with 8 unit
  tests. `npm run test:rust` runs it with `rust/missions_math` (15 tests).
- `npm run test:wizardconnect` is the committed browser test for NIP-06 login
  and publishing: it serves the app with Vite, runs a loopback TLS Nostr relay,
  drives Chromium over CDP, rejects an xpub-bearing `wallet_ready`, connects the
  local WizardConnect signer page, signs and publishes
  `Hello World from NIP-06 on BCHNostr using WizardConnect`, clears the local
  cache, reloads, and checks the note is rendered from the relay. It then logs
  in through isolated browser contexts with a dedicated wallet key and with
  NIP-06 account 1, verifies stored identity metadata, signs and publishes a
  note for each.

Note editing: no edit NIP is merged. BCHNostr implements the open NIP-41 proposal (nostr-protocol/nips PR #1090) by publishing kind 1010 edit events authored by the same key and referencing the original kind 1 event id (`noteEdits.ts`). Supporting clients resolve the newest edit on the original event id so replies, reactions, tips and boosts survive; clients without kind 1010 support show the original content instead of a duplicate. Edits require the same author pubkey and use deterministic ordering (highest created_at, then highest event id). The edited marker opens revision history (original plus each revision). Legacy `-edit-of` kind 1 replacement events from earlier BCHNostr builds remain readable. Thread replies can be edited and deleted from the reply menu. NIP-09 deletion requests include known kind 1010 edit event ids; public deletion is still an author-signed request and cannot be guaranteed across all relays or archives.

Intentionally not implemented because they need Lightning or Bitcoin ecash, not BCH: NIP-47 Nostr Wallet Connect (Lightning), NIP-57 Lightning zaps (kind 9735 receipts are still used for BCH tips and pledges), NIP-60/61 Cashu wallets and nutzaps (Bitcoin ecash), NIP-75 zap goals (Lightning) and NIP-87 Cashu/Fedimint discovery (Bitcoin ecash). NIP-15 Nostr Marketplace is marked unrecommended by its own spec in favor of NIP-99, which is implemented; NIP-03 OpenTimestamps (BTC anchors) is not added.
