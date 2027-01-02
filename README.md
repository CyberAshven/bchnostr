# BCHNostr local-first fork

This repository is a fork of BCHNostr from `bchreplyguy@bchnostr.com` (repository `bchnostr`, main at `557f2384e620e12ed5a8fcdbc9a7c7c9cafe3b25`). It combines the BCHNostr client into one maintainable GitHub repository with a local-first configuration.

## What changed in this fork

- WizardConnect sign-in sits on the login screen before any Nostr account step. A BCH wallet that advertises the `nostr_nip06` extension derives the Nostr identity from its own seed at `m/44'/1237'/0'/0/0` and signs inside the wallet. The browser stores only pairing credentials and the public key, never an nsec or xpub. Named xpubs from the standard hdwalletv1 handshake may reach page memory inside the library; they are not stored or passed on, and a wallet that only needs Nostr login is asked to send `paths: []`.
- The old `wizardconnect-session` localStorage entry, which contained xpub paths, is removed on startup.
- WizardConnect and QR generation are bundled locally. QR codes, including the pairing QR, are generated in the browser and never sent to `api.qrserver.com` or a runtime CDN. The runtime libraries mainnet-js, libauth, CashLab Cauldron, tlock-js and hls.js are bundled from the lockfile; the client's `script-src` allows only `'self'` and `'wasm-unsafe-eval'`.
- The client does not contact the former operator relay or server. `relay.bchnostr.com` is on the relay block list and is removed from default relay lists, propagation paths, profile relay lookups, saved settings and serverless functions. The NIP-05 directory is read from the local build file. Link previews are plain domain cards with no request, so scrolling a feed does not contact linked sites or bchnostr.com. Push registration and heartbeat calls are removed from startup. The swap button opens swap.thorchain.org in a new tab; no local THORChain widget page is served.
- The paid @bchnostr.com name claim form is not shown in this copy. A profile with an existing @bchnostr.com name shows verified only when the local directory confirms it, otherwise claimed, not confirmed yet.
- Direct messages use NIP-17: kind 14 rumors inside NIP-59 gift wraps with NIP-44 encryption, kind 10050 DM relay lists, and the Paytaca discovery relay. New messages go out only this way; old NIP-04 kind 4 messages stay readable and are marked old kind 4.
- bChat compatibility: posts or replies containing `#BCHAT`, and replies to bChat events, also carry the uppercase `t=BCHAT` tag that bChat's feed and reply queries use; bChat posts and replies stay viewable in BCHNostr by note id.
- MLS group chats: `/groups` offers open groups on kind 445 and private groups gift-wrapped to each member (capped at 8 members), using the Marmot / NIP-EE engine shared with OPTN Wallet (`ts-mls`, key packages 443 / 30443, gift-wrapped welcomes 444, kind 445 group events and kind 9 messages with NIP-01 ids). It also carries the OPTN 0xF2F1 account-identity proof when the active signer can sign a raw digest (nsec or business key; present peer proofs are checked and a wrong one is refused), speaks current Paytaca NIP-EE (kind 445 with the NIP-44 exporter and Paytaca text credentials), and keeps the legacy Paytaca kind 30078 envelope plus both `paytaca:mls-key-package` and `paytaca:mls-kp` key package forms as best effort under the NIP-78 AUTH guidance. The relay pool answers NIP-42 AUTH challenges. The standard NIP support matrix is in `NIP.md`.
- No address of `proxy.shakespeare.diy` remains in the client. Wallet, stamp, campaign and payment lookups go directly to public explorers, and price lookups go directly to CoinGecko, Coinbase and Kraken. Those services see the user's IP address, and address or txid lookups also see the queried address or txid. Exchange rate and public directory lookups go directly to their hosts.
- Decentralized name search resolves directly from the browser: Namecoin `.bit` / `d/` / `id/` over ElectrumX WebSocket, ENS `.eth` via public Ethereum JSON-RPC (`nostr` text record and ENSIP-9 coin type 1237), Unstoppable Domains `.crypto`, `.nft`, `.x`, `.wallet`, `.blockchain`, `.bitcoin`, `.dao` and `.888` via the Polygon UNS ProxyReader, and Handshake names in explicit forms (`alice/`, `alice.hns`, `alice@alice.hns`, `hns:alice`) over Handshake DoH TXT records (`_nostr` wildroot format and Nostr.Name root TXT). The Namecoin resolver came from mstrofnone's bchstr24 pull request. Public RPC and DoH endpoints see the queried name and the user IP address.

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

## WizardConnect NIP-06

The extension and message format are documented in [docs/wizardconnect-nip06.md](docs/wizardconnect-nip06.md). The wallet side must derive the NIP-06 key from its own mnemonic and answer the `nostr_sign_event_request`, `nostr_nip44_*` and `nostr_nip04_*` messages. The client side is implemented in `src/lib/wizardconnect/nip06.ts`.

## Licence

The changes of this fork are under AGPL-3.0. The original part comes from an upstream snapshot with no LICENSE file, so the original part needs the yes of its author before redistribution or public deployment. See [LICENSE](LICENSE) for the GNU Affero General Public License v3.0 text.
