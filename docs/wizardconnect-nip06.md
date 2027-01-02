# WizardConnect Nostr sign-in

WizardConnect lets a BCH wallet sign Nostr events and NIP-44/NIP-04 payloads without exporting private keys. A wallet advertises one of two wallet-held Nostr identities in `wallet_ready`:

- `nostr_wallet_key`: a dedicated wallet key that is not derived from the BCH seed. This is the privacy-preferred mode because signing stays inside the wallet without linking the Nostr identity to the wallet's on-chain seed.
- `nostr_nip06`: a NIP-06 key derived from the wallet seed at `m/44'/1237'/<account>'/0/0`. Account 0 is the default; non-zero accounts let a wallet offer separate personas, but every account stays tied to the seed.

NIP-06 itself is marked `draft` and `unrecommended` (prefer a single nsec). Treat WizardConnect NIP-06 as a convenience login, not as an identity unlinked from the wallet. For a separate identity, use a dedicated wallet key, a locally stored nsec, or a NIP-46 bunker.

## Session rules

- The Nostr login is a separate capability from payment xpub access. A `wallet_ready` whose `session.hdwalletv1.paths` is non-empty is rejected with:

  `This wallet sent xpub paths with the Nostr login. For privacy, the wallet must send an empty paths list for Nostr sign-in, or use a separate wallet/key.`

  Wallets that only offer Nostr sign-in must send `paths: []`. The client never stores, logs, or uses xpubs, and the WizardConnect library session cache is disabled because it would persist xpub paths in localStorage.
- If a wallet advertises both `nostr_wallet_key` and `nostr_nip06`, the dedicated key is selected.
- Extensions may appear under `wallet_ready.session.hdwalletv1.extensions` or top-level `wallet_ready.extensions`. The pubkey must be 64 lowercase hex characters (uppercase input is normalized) and not all zeroes.
- The wallet keeps the private key. The browser receives only a public identity and signatures or ciphertexts.

## Dedicated wallet key extension

A wallet that holds a random or imported Nostr key that is not derived from the BCH seed advertises:

```json
{
  "extensions": {
    "nostr_wallet_key": {
      "pubkey": "<64 hex characters>"
    }
  }
}
```

A dedicated key advertisement must not include a derivation `path`. A seed-derived key must use `nostr_nip06` instead.

## NIP-06 extension

```json
{
  "extensions": {
    "nostr_nip06": {
      "pubkey": "<64 hex characters>",
      "path": "m/44'/1237'/0'/0/0"
    }
  }
}
```

The path defaults to `m/44'/1237'/0'/0/0` when omitted. Accepted paths are `m/44'/1237'/<account>'/0/0` with a canonical decimal `account` from `0` to `2147483647` (BIP-32 hardened index range). Other paths are rejected.

A wallet can use a non-zero account index for a separate persona, for example `m/44'/1237'/1'/0/0`. Personas only stay separate if the wallet keeps their signing sessions and public disclosure separate; all accounts still derive from the same seed.

## Messages

All messages use the WizardConnect `ProtocolMessage` shape with `action`, `time` in Unix seconds, and a `sequence` that correlates a request with its response. Requests go from the dapp to the wallet on the pinned relay client. Responses go from the wallet to the dapp. A response with an `error` string rejects the request.

### Sign a Nostr event

Request:

```json
{
  "action": "nostr_sign_event_request",
  "sequence": 1,
  "time": 1798761600,
  "event": {
    "pubkey": "<64 hex>",
    "kind": 1,
    "created_at": 1798761600,
    "tags": [["t", "bchnostr"]],
    "content": "hello"
  },
  "userPrompt": "Sign Nostr event with your wallet identity"
}
```

The prompt for `nostr_nip06` identities is `Sign Nostr event with your NIP-06 identity`. Response:

```json
{
  "action": "nostr_sign_event_response",
  "sequence": 1,
  "time": 1798761601,
  "event": {
    "id": "<64 hex>",
    "pubkey": "<64 hex>",
    "kind": 1,
    "created_at": 1798761600,
    "tags": [["t", "bchnostr"]],
    "content": "hello",
    "sig": "<128 hex>"
  }
}
```

The wallet must sign the exact request event with the advertised identity key using BIP-340 Schnorr. The dapp verifies the returned event signature, the pubkey and every requested field before using it.

### NIP-44 and NIP-04

The same request and response pattern covers encryption with the advertised key:

| Request action | Response action | Request fields | Response field |
| --- | --- | --- | --- |
| `nostr_nip44_encrypt_request` | `nostr_nip44_encrypt_response` | `peerPubkey`, `plaintext` | `ciphertext` |
| `nostr_nip44_decrypt_request` | `nostr_nip44_decrypt_response` | `peerPubkey`, `ciphertext` | `plaintext` |
| `nostr_nip04_encrypt_request` | `nostr_nip04_encrypt_response` | `peerPubkey`, `plaintext` | `ciphertext` |
| `nostr_nip04_decrypt_request` | `nostr_nip04_decrypt_response` | `peerPubkey`, `ciphertext` | `plaintext` |

NIP-44 v2 is the preferred scheme for new messages. NIP-04 is included only for legacy direct messages.

## Privacy and storage

- A dedicated wallet key or independent nsec/bunker identity avoids the seed link. A NIP-06 identity is derived from the wallet seed and remains linked to that wallet even if xpubs are never shared.
- A `wallet_ready` with non-empty `hdwalletv1.paths` is rejected before the identity is accepted or stored. The client does not store, log, or send xpubs. The WizardConnect library parses the raw `wallet_ready` message before this client sees it, so wallets must not put xpubs in the Nostr sign-in handshake at all.
- The dapp disables the WizardConnect library session cache, which would otherwise persist xpub paths in localStorage.
- The dapp stores only the pairing relay credentials (`privateKey`, `secret`, `walletPublicKey`), wallet label/icon, public key, identity source (`nostr_wallet_key` or `nostr_nip06`) and NIP-06 path under `bchnostr:wizardconnect-nip06`. No xpub is stored.
- The old `wizardconnect-session` localStorage entry from the upstream wallet panel is removed on startup because it stored xpubs.
- The pairing QR code is generated locally. The dapp does not send the pairing URI or xpubs to an external QR service or operator server.
- The standard WizardConnect transport uses NIP-44 and NIP-59 over its configured relay (`wss://relay.riften.net` and `wss://relay.cauldron.quest`). Relay operators see the IP address, time and delivery keys; content is encrypted and they do not see xpubs or the Nostr private key.
- A public profile BCH address and the bChat `cashaddr` tags attached to compatible posts are public. If the address comes from the same wallet seed as a NIP-06 identity, anyone can link the posts to that wallet's on-chain activity. Use a separate address or identity for unlinkable activity.
- NIP-4E decoupled encryption keys (draft) are not a substitute for separating the signing identity, because the public signing npub remains static. NIP-17 compatibility for decoupled encryption keys is described in `NIP.md`.

## Local test wallet

`test-wallet/` is the local signer used by `npm run test:wizardconnect`. Query options:

- `?mode=nip06` (default) derives a NIP-06 key from the fixed test mnemonic.
- `?mode=dedicated` generates a dedicated key that is not derived from the seed.
- `?account=<n>` selects a NIP-06 account index.
- `?xpub=1` adds an xpub path so the browser test verifies the dapp rejects it.
