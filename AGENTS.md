# Project Overview

**BCHNostr** — a decentralized social network combining Nostr identity with
Bitcoin Cash payments. "Freedom to Connect. Power to Reward."

This codebase was **recovered from a production Vite source map**
(`sourcesContent`), so it is the original application code rather than a
scaffolded template. Do not assume MKStack template conventions apply — this
app has its own hand-rolled Nostr layer and does **not** use Nostrify or
shadcn/ui.

## Technology Stack

- **React 19.x** — hooks, `lazy`/`Suspense` route splitting
- **TailwindCSS 4.x** — utility-first styling, configured entirely in `src/index.css`
- **Vite** — dev server and production bundler
- **nostr-tools** — Nostr primitives (`finalizeEvent`, `getPublicKey`, `nip04`, `nip19`, …)
- **TanStack Query** — used sparingly; most Nostr state is hand-managed
- **react-router-dom** — client-side routing
- **lucide-react** — icon set
- **TypeScript** — strict mode. **Never use the `any` type in new code.**

There is **no** component library. All UI is bespoke Tailwind markup.

## Project Structure

- `src/App.tsx` — router, global `ErrorBoundary`, providers, referral/ban bootstrap. All pages are lazy-loaded here.
- `src/main.tsx` — entry point, pre-React crash-recovery UI, localStorage sanitization.
- `src/components/` — shared UI (`Layout`, `PostCard`, `Composer`, `NoteContent`, `BCHTipButton`, `LoginDialog`, …).
- `src/pages/` — one component per route (~60 pages: feed, profile, messages, marketplace, exchange, crowdfund, radio, games, …).
- `src/hooks/` — custom hooks (`useNostrQuery`, `useNostrPublish`, `useCurrentUser`, `useTipWallet`, `useBCHPrice`, …).
- `src/lib/` — framework-free logic (`platform.ts`, `exchange.ts`, `crowdfund.ts`, `chess.ts`, `trustScore.ts`, …).
- `src/contexts/` — `AppContext`, `RadioPlayerContext`.
- `public/` — `favicon.svg`, `manifest.webmanifest`, `sw-push.js` (Web Push service worker), `_redirects`, `robots.txt`.

**Always read an existing file before modifying it.**

## Nostr Layer

This app does **not** use Nostrify. Two hand-written hooks form the core:

- **`src/hooks/useNostrQuery.ts`** — subscribes to read relays, merges in
  locally-published events, and de-duplicates replaceable / addressable kinds
  (keeping only the newest per `author+kind[+d]`). Also exports
  `preconnectRelays()`.
- **`src/hooks/useNostrPublish.ts`** — signs and publishes events, owns the
  relay lists (`getReadRelays()`) and the local event cache (`getLocalEvents()`).

Signing supports nsec (`src/lib/nsecSigner.ts`), NIP-07 extensions, and remote
signers. Keys live in `localStorage`, so **XSS is catastrophic** — see Security.

### Custom kinds

Documented in **`NIP.md`**. Summary: kind `7687` (community flags and operator
bans), `25050` (BCH Rooms WebRTC signalling), `30100` (P2P exchange offer),
`30101` (P2P exchange trade), `30499` (business profile). Most other features
ride on NIP-78 kind `30078` distinguished by `d` and `t` tags.

BCH Rooms otherwise use standard NIP-53 kinds: `30312` (meeting space) and
`10312` (presence + raised hand). The roster is built from `10312` presence
with a timeout, never from WebRTC join/leave — see `src/lib/rooms.ts`.

**Whenever you add or change a custom kind, update `NIP.md`.**

### Trust boundaries

Nostr signatures prove authorship, not trustworthiness. In this codebase:

- **Operator bans** (kind 7687 with `bchnostr-ban`) are only valid from
  `OPERATOR_PUBKEY` in `src/lib/platform.ts`. Always filter `authors`.
- **Addressable events** (30078, 30100, 30101) are user-owned — a `d` tag is
  not a trust boundary. Filter by `authors` or validate per-event.
- **Public UGC** (kind 1 notes, reactions, feeds) does not need author filtering.

## Bitcoin Cash Layer

- `src/lib/platform.ts` — operator pubkey, platform fee address, fee maths.
  The platform takes **1%** of tips, **deducted from** (not added to) the
  amount; below the 546-sat dust limit the fee becomes implicit.
- `src/hooks/useTipWallet.ts` — in-browser BCH wallet (WIF stored in
  `localStorage`, key `tip-wallet-wif`). `preloadWallet()` runs at startup.
- `src/hooks/useBCHPrice.ts` — price feed, `initBCHPrice()` at startup.
- `src/lib/exchange.ts` — non-custodial P2P exchange with fidelity bonds and a
  0.5% protocol fee baked into the settlement transaction.

**Never** log, transmit, or expose WIF keys or nsec values.

## Styling

All theming lives in `src/index.css` — there is no `tailwind.config`. It defines:

- CSS custom properties for the emerald/BCH colour scheme (light + `.dark`).
- `@theme inline` mappings so Tailwind utilities resolve to those variables.
- Named animations exposed as `--animate-*` (boost glow, speaking, shake, …).
- Bespoke classes the app depends on: `.text-bch-gradient`, `.glass-card`,
  `.bch-pulse`, `.boost-badge`, `.boost-shimmer`, `.feed-post-contain`,
  `.trending-hero`, `.sc-enter`, `.clips-page` / `.clips-feed` / `.clips-item`,
  `.prose-bch`, `.scrollbar-hide`, `.safe-area-top` / `.safe-area-bottom`.

Dark mode is a `.dark` class on `<html>`, toggled by `src/hooks/useTheme.ts`
(persisted to `bchnostr:theme`).

If you add a class that is not a Tailwind utility, you **must** define it in
`src/index.css` or it will silently do nothing.

## Conventions

- `localStorage` keys are namespaced `bchnostr:*`.
- Long lists use `.feed-post-contain` (`content-visibility`) for performance;
  popovers therefore render through `createPortal` to escape containment (see
  `BCHTipButton`).
- Elements marked `.no-navigate` opt out of card-level click-through navigation.
- Pages are lazy-loaded in `App.tsx`; add new routes the same way.

## Security Model

Nostr private keys and the BCH wallet WIF are stored **in plaintext in
`localStorage`**. A single XSS permanently drains both identity and funds.

- **Never** use `dangerouslySetInnerHTML` / `innerHTML` with event data.
- `index.html` ships a restrictive CSP. `script-src` allows `'self'`,
  `'wasm-unsafe-eval'`, `https://esm.sh` and `https://cdn.jsdelivr.net` because
  `WizardConnect` and `hls.js` are imported at runtime from esm.sh. **Never**
  add `'unsafe-eval'` or `'unsafe-inline'` to `script-src`.
- Sanitize any event-sourced URL before using it as `href`, `src`, or in CSS.

## Validating Your Changes

Your task is not finished until the code type-checks and builds. In order:

1. **Type check** (required)
2. **Build** (required)
3. **Lint** (recommended)
4. **Git commit** (required)

**Always commit when you are finished.**
