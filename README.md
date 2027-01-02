# BCHNostr local-first fork

This repository is a fork of BCHNostr from `bchreplyguy@bchnostr.com` (repository `bchnostr`, main at `557f2384e620e12ed5a8fcdbc9a7c7c9cafe3b25`). It combines the BCHNostr client into one maintainable GitHub repository with a local-first configuration.

## What changed in this fork

- WizardConnect sign-in sits on the login screen before any Nostr account step. A BCH wallet can advertise `nostr_wallet_key` (a dedicated wallet key not derived from the BCH seed, preferred for privacy), `nostr_nip06` (a NIP-06 key from its own seed at `m/44'/1237'/<account>'/0/0`, account 0 default, non-zero accounts optional per wallet) or `nostr_cashaccount` (CashAccounts v2 bound key derived from `HMAC-SHA512(wallet_seed, "CashAccounts/Nostr" || category)` and `m/44'/1237'/<rotation>'/0/0`). Signing stays inside the wallet. A `wallet_ready` that includes any xpub path in `session.hdwalletv1.paths` is rejected, wallets for Nostr login must send `paths: []`, and the browser stores only pairing credentials, the public key, the identity source and the NIP-06 path or CashAccount binding metadata, never an nsec or xpub. A NIP-06 identity is a convenience login tied to the wallet seed; a CashAccount-bound identity is also publicly committed in the Identity NFT and linked to that CashAccount by design. CashAccount-bound login is verified against a trusted resolver set with `VITE_CASHACCOUNT_RESOLVER_URL` (or the `bchnostr:cashaccount-resolver-url` storage override). A confirmed same-owner key rotation copies eligible local BCHNostr data from the old pubkey to the new one; a transfer changes the owner spend key and copies nothing. Old Nostr events, followers, tips and DMs stay under the old key. A dedicated wallet key, nsec or bunker identity is recommended for a separate identity.
- The old `wizardconnect-session` localStorage entry, which contained xpub paths, is removed on startup.
- WizardConnect and QR generation are bundled locally. QR codes, including the pairing QR, are generated in the browser and never sent to `api.qrserver.com` or a runtime CDN. The runtime libraries mainnet-js, libauth, CashLab Cauldron, tlock-js and hls.js are bundled from the lockfile; the client's `script-src` allows only `'self'` and `'wasm-unsafe-eval'`.
- Relay propagation respects local-only configurations: when every configured relay is loopback or private-network, reply, mention, edit, deletion and contact propagation does not add hardcoded public relays such as Primal, nos.lol or purplepag.es.
- The client does not contact the former operator relay or server. `relay.bchnostr.com` is on the relay block list and is removed from default relay lists, propagation paths, profile relay lookups, saved settings and serverless functions. The NIP-05 directory is read from the local build file. Link previews are plain domain cards with no request, so scrolling a feed does not contact linked sites or bchnostr.com. Push registration and heartbeat calls are removed from startup. The swap button opens swap.thorchain.org in a new tab; no local THORChain widget page is served.
- The paid @bchnostr.com name claim form is not shown in this copy. A profile with an existing @bchnostr.com name shows verified only when the local directory confirms it, otherwise claimed, not confirmed yet.
- Direct messages use NIP-17: kind 14 rumors inside NIP-59 gift wraps with NIP-44 encryption, kind 10050 DM relay lists, and the Paytaca discovery relay. Paytaca's shared DM features work both ways: reply `e`, `subject` and `edit` tags, wrapped kind-7 emoji reactions and `-emoji` removals, wrapped `👀` read receipts, wrapped kind-5 deletions, and kind-15 AES-GCM encrypted file messages (uploaded to NIP-96 nostr.download; Paytaca Blossom files and older inline `data:` kind-15 files stay readable). New messages go out only this way; old NIP-04 kind 4 messages stay readable and are marked old kind 4. For NIP-4E compatibility (draft), sending resolves a recipient's kind 10044 `n` encryption key and falls back to the identity key, and receiving accepts a seal `n` tag from senders with a decoupled encryption key while still authenticating the rumor against the seal signing identity. Kind 10044, 4454 and 4455 publishing is not done yet.
- WizardConnect privacy: profile BCH addresses and the bChat `cashaddr` tags added to compatible posts are public. Settings warns WizardConnect users that reusing an address from the same wallet seed links posts to wallet activity; use a dedicated wallet key, separate signer or separate address for unlinked activity.
- First-class note edit and delete: public kind 1 notes and thread replies can be edited from the post or reply menu using the open NIP-41 proposal (nostr-protocol/nips PR #1090): kind 1010 edit events carry the original event id and same author, so replies, reactions, tips and boosts stay attached while supporting clients show the latest content. Legacy `-edit-of` kind 1 edits remain readable. The edited marker opens the revision history (original plus each kind 1010 revision). Thread replies now have Edit and Delete menu actions. NIP-09 deletion requests include e + k tags, add the a coordinate for addressable events, include all known kind 1010 edit event ids, and broadcast to wider write relays; NIP-62 Request to Vanish remains under Settings > Security. Public deletion is still a request that cooperating relays and clients must honor.
- bChat (Selene Wallet, `bchat.cash`) compatibility: posts or replies containing `#BCHAT`, and replies to bChat events, also carry the uppercase `t=BCHAT` tag that bChat's feed and reply queries use, plus bChat's `name`, `handle`, `profilePic` and `cashaddr` event tags. Reposts of bChat-tagged notes include the same tags. BCHNostr reads and writes bChat's `cashaddr` kind-0 profile field, and honors NIP-09 kind-5 deletions from any note author. bChat posts and replies stay viewable in BCHNostr by note id.
- MLS group chats: `/groups` offers open groups on kind 445 and private groups gift-wrapped to each member (capped at 8 members), using the Marmot / NIP-EE engine shared with OPTN Wallet (`ts-mls`, key packages 443 / 30443, gift-wrapped welcomes 444, kind 445 group events and kind 9 messages with NIP-01 ids). It also carries the OPTN 0xF2F1 account-identity proof when the active signer can sign a raw digest (nsec or business key; present peer proofs are checked and a wrong one is refused), speaks current Paytaca NIP-EE (kind 445 with the NIP-44 exporter and Paytaca text credentials), and keeps the legacy Paytaca kind 30078 envelope plus both `paytaca:mls-key-package` and `paytaca:mls-kp` key package forms as best effort under the NIP-78 AUTH guidance. The relay pool answers NIP-42 AUTH challenges. The standard NIP support matrix is in `NIP.md`.
- No address of `proxy.shakespeare.diy` remains in the client. Wallet, stamp, campaign and payment lookups go directly to public explorers, and price lookups go directly to CoinGecko, Coinbase and Kraken. Those services see the user's IP address, and address or txid lookups also see the queried address or txid. Exchange rate and public directory lookups go directly to their hosts.
- Decentralized name search resolves directly from the browser: Namecoin `.bit` / `d/` / `id/` over ElectrumX WebSocket, ENS `.eth` via public Ethereum JSON-RPC (`nostr` text record and ENSIP-9 coin type 1237), Unstoppable Domains `.crypto`, `.nft`, `.x`, `.wallet`, `.blockchain`, `.bitcoin`, `.dao` and `.888` via the Polygon UNS ProxyReader, and Handshake names in explicit forms (`alice/`, `alice.hns`, `alice@alice.hns`, `hns:alice`) over Handshake DoH TXT records (`_nostr` wildroot format and Nostr.Name root TXT). The Namecoin resolver came from mstrofnone's bchstr24 pull request. Public RPC and DoH endpoints see the queried name and the user IP address.

## NIPs and MLS

Short summaries of the supported NIPs and MLS. Full details are in [NIP.md](NIP.md).

| NIP | Summary |
| --- | --- |
| NIP-01 | Events, filters, subscriptions, OK/EOSE. |
| NIP-02 | Contact/follow lists (kind 3). |
| NIP-04 | Legacy old kind 4 DM read-only; WebRTC room signals. |
| NIP-05 | Identifier verification, local directory and decentralized name lookup. |
| NIP-06 | Key derivation from wallet seed (`m/44'/1237'/<account>'/0/0`, WizardConnect; account 0 default, non-zero accounts optional; dedicated wallet key preferred for privacy). CashAccount-bound WizardConnect keys use a category-scoped CashAccounts v2 seed with the same path and are verified against the Identity NFT binding. |
| NIP-07 | `window.nostr` signer interface. |
| NIP-09 | Deletion requests (kind 5), including author-verified deletions by other clients. |
| NIP-10 | Reply/root `e` tags and threads. |
| NIP-11 | Relay information documents. |
| NIP-13 | Optional proof-of-work mining for posts. |
| NIP-14 | Subject tags. |
| NIP-17 | Private 1:1 DMs: kind 14 rumor in NIP-44/NIP-59 gift wrap, kind 10050 relay list, plus Paytaca reactions, read receipts, edits, replies, subjects, deletions and kind-15 files; NIP-4E draft compatibility for kind 10044 and seal `n` encryption keys with identity fallback. |
| NIP-18 | Reposts (kind 6/16). |
| NIP-19 | Bech32 entities: `npub`, `nsec`, `note`, `nevent`, `nprofile`, `naddr`. |
| NIP-21 | `nostr:` URI references. |
| NIP-22 | Kind 1111 comments/replies. |
| NIP-23 | Long-form articles (kind 30023). |
| NIP-24 | Extra profile metadata: website, banner, bot, birthday. |
| NIP-25 | Reactions (kind 7). |
| NIP-27 | Mentions and note references. |
| NIP-29 | Relay-hosted groups: metadata, chat, join/leave, moderation, membership. |
| NIP-30 | Custom emoji. |
| NIP-31 | Unknown event fallback using `alt` summaries. |
| NIP-32 | Labels and content-origin tags. |
| NIP-34 | Git repositories, patches, PRs, issues and statuses. |
| NIP-35 | Torrent index (kind 2003) and comments (2004), magnet links, files, trackers, external ids. |
| NIP-36 | Content warnings. |
| NIP-37 | Encrypted draft wraps, checkpoints and private relay lists. |
| NIP-38 | User statuses (kind 30315). |
| NIP-39 | Linked social accounts and proof checks (kind 10011). |
| NIP-40 | Event expiration. |
| NIP-42 | Relay AUTH (kind 22242). |
| NIP-43 | Relay roles, membership lists and join/leave requests. |
| NIP-44 | Versioned encrypted payloads. |
| NIP-45 | Relay `COUNT` and HyperLogLog counts. |
| NIP-46 | Remote signer bunker login. |
| NIP-48 | Bridged-event proxy tags and badges. |
| NIP-49 | `ncryptsec` encrypted key export. |
| NIP-50 | Full-text search relays. |
| NIP-51 | Mute list, bookmarks and playlists. |
| NIP-52 | Calendar events and RSVPs. |
| NIP-53 | Live streams, live chat, rooms and presence. |
| NIP-54 | Wiki articles, redirects, merge requests and Djot rendering. |
| NIP-55 | Android Amber signer callbacks. |
| NIP-56 | Partial: moderation reports; community flags use app kind 7687. |
| NIP-57 | Partial: kind 9735 receipts for BCH tips/pledges; no Lightning zaps. |
| NIP-58 | Badges and badge awards. |
| NIP-59 | Gift-wrap seals and wraps. |
| NIP-5A | Nsites: static site manifests and path resolution. |
| NIP-62 | Request to vanish. |
| NIP-64 | Chess PGN events. |
| NIP-65 | Relay list read/write configuration (kind 10002). |
| NIP-66 | Relay liveness monitoring and consensus. |
| NIP-67 | EOSE completeness hints. |
| NIP-68 | Picture-first feeds (kind 20). |
| NIP-69 | P2P order mirror (kind 38383). |
| NIP-70 | Protected events. |
| NIP-71 | Addressable video events (34235/34236). |
| NIP-72 | Communities (34550/4550). |
| NIP-73 | External content IDs. |
| NIP-77 | Negentropy sync. |
| NIP-78 | Application data (kind 30078; best-effort legacy Paytaca MLS envelope). |
| NIP-7D | Forum threads (kind 11). |
| NIP-82 | Software apps, releases and asset templates. |
| NIP-84 | Highlights (kind 9802). |
| NIP-85 | Trusted assertions and provider lists. |
| NIP-86 | Relay management JSON-RPC client with NIP-98 auth. |
| NIP-88 | Polls and votes. |
| NIP-89 | Client tag on authored content. |
| NIP-92 | `imeta` media attachments. |
| NIP-94 | File metadata (kind 1063). |
| NIP-96 | HTTP file uploads. |
| NIP-98 | HTTP auth (kind 27235). |
| NIP-99 | Classified listings (kind 30402). |
| NIP-41 (draft PR #1090) | Short note edits via kind 1010 events referencing the original kind 1 event id; no merged NIP yet. |
| NIP-A0 | Voice messages (kind 1222/1244). |
| NIP-A3 | Payment targets via `payto` tags (kind 10133). |
| NIP-A4 | Public messages (kind 24). |
| NIP-B0 | Web bookmarks (kind 39701). |
| NIP-B7 | Blossom uploads and blob URLs (BUD-02). |
| NIP-BE | Draft BLE transport codec, role negotiation and Web Bluetooth GATT client. |
| NIP-C0 | Code snippets (kind 1337). |
| NIP-C7 | Live chat kind 9 with quoted replies. |
| NIP-CC | Geocaching listings, found and comment logs, verification events and curation trails. |
| NIP-CD | Slash commands: definitions, installed list and parsing (never executed). |
| NIP-F4 | Podcasts: shows, episodes and favorites. |
| NIP-EE / Marmot | MLS group chats: open/private groups, key packages (443/30443), welcomes (444), kind 445 events, kind 9 messages, Marmot v2, Paytaca/OPTN compatible. |

Not implemented because they need Lightning or Bitcoin ecash, not BCH: NIP-47 Nostr Wallet Connect (Lightning), NIP-60/61 Cashu, NIP-75 Zap Goals, NIP-87 Cashu/Fedimint discovery, and NIP-57 Lightning zaps (only kind 9735 receipts for BCH tips/pledges are used). NIP-15 Nostr Marketplace is unrecommended in favor of NIP-99, which is implemented; NIP-03 OpenTimestamps (BTC anchors) is not added.

## Development

Install the locked dependencies without running install scripts:

```sh
npm ci --ignore-scripts
```

Then use the tools directly:

```sh
npx --no-install tsc --noEmit
npx --no-install eslint .
npx --no-install vitest run
npx --no-install vite build
```

The repository still has pre-existing TypeScript and ESLint errors from the recovered source snapshot. New code should not add to them.

## Rust core

The BCH Missions fiat-to-satoshi arithmetic lives in `rust/missions_math` and uses exact arbitrary-precision integer arithmetic with no external crates. It compiles to WebAssembly with the toolchain pinned in `rust-toolchain.toml`. `src/lib/rust/missionsMathWasm.ts` is generated from the Rust source and committed; rebuild it with `npm run build:wasm`. The GitHub build runs the Rust tests and checks that the generated file matches a fresh build. `missionsMath.ts` is the JavaScript API over the bundled core.

## WizardConnect Nostr sign-in

The extension and message format are documented in [docs/wizardconnect-nip06.md](docs/wizardconnect-nip06.md). A wallet advertises `nostr_wallet_key` (dedicated key, no BCH seed link), `nostr_nip06` (seed-derived NIP-06 key, account index selectable by the wallet) or `nostr_cashaccount` (CashAccounts v2 bound key with network, category, rotation and pubkey) and answers the `nostr_sign_event_request`, `nostr_nip44_*` and `nostr_nip04_*` messages. `wallet_ready` sessions with non-empty xpub `paths` are rejected. The client side is implemented in `src/lib/wizardconnect/nip06.ts`, with CashAccount validation, resolver access and same-owner local migration in `src/lib/cashaccount.ts`.

## Licence

The changes of this fork are under AGPL-3.0. The original part comes from an upstream snapshot with no LICENSE file, so the original part needs the yes of its author before redistribution or public deployment. See [LICENSE](LICENSE) for the GNU Affero General Public License v3.0 text.
