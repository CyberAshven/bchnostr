# BCHNostr local-first fork

This repository is a fork of BCHNostr from `bchreplyguy@bchnostr.com` (repository `bchnostr`, main at `557f2384e620e12ed5a8fcdbc9a7c7c9cafe3b25`). It combines the BCHNostr client into one maintainable GitHub repository with a local-first configuration.

## What changed in this fork

- WizardConnect sign-in sits on the login screen before any Nostr account step. A BCH wallet that advertises the `nostr_nip06` extension derives the Nostr identity from its own seed at `m/44'/1237'/0'/0/0` and signs inside the wallet. The browser only stores pairing credentials and the public key, never an nsec or xpub.
- The old `wizardconnect-session` localStorage entry, which contained xpub paths, is removed on startup.
- WizardConnect and QR generation are bundled locally. Pairing QR codes and payment QR codes no longer go through `api.qrserver.com` or a runtime CDN.
- No operator relay or operator server is contacted by default. `wss://relay.bchnostr.com` is gone from default relay lists and propagation paths. The NIP-05 directory is read from the local build file. Push registration and heartbeat calls are removed from startup.
- Wallet and price lookups go directly to explorers and price APIs instead of `proxy.shakespeare.diy`, so addresses and txids are not disclosed to that proxy.
- Namecoin `.bit` search from mstrofnone's bchstr24 pull request is included and resolves directly over Namecoin ElectrumX WebSocket in the browser.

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

## WizardConnect NIP-06

The extension and message format are documented in [docs/wizardconnect-nip06.md](docs/wizardconnect-nip06.md). The wallet side must derive the NIP-06 key from its own mnemonic and answer the `nostr_sign_event_request`, `nostr_nip44_*` and `nostr_nip04_*` messages. The client side is implemented in `src/lib/wizardconnect/nip06.ts`.

## Upstream licence

The upstream snapshot did not include a LICENSE file. Check the terms with the upstream author before redistribution or public deployment.
