# WizardConnect NIP-06 sign-in

The fork uses WizardConnect at the login screen, before any Nostr account step. A compatible BCH wallet derives a Nostr identity from its own seed at the NIP-06 path and signs through the encrypted WizardConnect relay. The browser never receives the private key. The standard hdwalletv1 handshake may include named xpubs in the wallet session paths, so those xpubs can reach page memory inside the library; this client does not store them or pass them on. A wallet that only needs Nostr login should send `paths: []`.

## Path

NIP-06 default identity path:

```
m/44'/1237'/0'/0/0
```

The identity is tied to the wallet seed. It does not move to another wallet, and restoring it needs the same wallet seed or the pairing credentials for the same wallet.

A wallet that only uses this extension for Nostr login should send an empty `paths` list in `wallet_ready.session.hdwalletv1`. The NIP-06 extension carries the public key and does not require any xpub.

## Wallet extension

The wallet advertises the extension in the standard `hdwalletv1` session extensions, with the NIP-06 x-only public key:

```json
{
  "extensions": {
    "nostr_nip06": {
      "pubkey": "<64 lowercase hex characters>",
      "path": "m/44'/1237'/0'/0/0"
    }
  }
}
```

The dapp accepts the extension from `wallet_ready.session.hdwalletv1.extensions.nostr_nip06` or from the top-level `wallet_ready.extensions.nostr_nip06`. The path must be the standard NIP-06 path and the pubkey must be 32 bytes of lowercase hex.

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
  "userPrompt": "Sign Nostr event with your NIP-06 identity"
}
```

Response:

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

The wallet must sign the exact request event with the NIP-06 key using BIP-340 Schnorr. The dapp verifies the returned event signature, the pubkey and every requested field before using it.

### NIP-44 and NIP-04

The same request and response pattern covers encryption with the NIP-06 key:

| Request action | Response action | Request fields | Response field |
| --- | --- | --- | --- |
| `nostr_nip44_encrypt_request` | `nostr_nip44_encrypt_response` | `peerPubkey`, `plaintext` | `ciphertext` |
| `nostr_nip44_decrypt_request` | `nostr_nip44_decrypt_response` | `peerPubkey`, `ciphertext` | `plaintext` |
| `nostr_nip04_encrypt_request` | `nostr_nip04_encrypt_response` | `peerPubkey`, `plaintext` | `ciphertext` |
| `nostr_nip04_decrypt_request` | `nostr_nip04_decrypt_response` | `peerPubkey`, `ciphertext` | `plaintext` |

NIP-44 v2 is the preferred scheme for new messages. NIP-04 is included only for legacy direct messages.

## Privacy and storage

- The wallet keeps the NIP-06 secret key and never exports it. The standard hdwalletv1 handshake may include named xpubs, which can reach page memory inside the WizardConnect library. This client does not store them, log them or send them on. Wallets that only need Nostr login should send `paths: []`.
- The dapp disables the WizardConnect library session cache, which would otherwise persist xpub paths in localStorage.
- The dapp stores only the pairing relay credentials (`privateKey`, `secret`, `walletPublicKey`), wallet label and NIP-06 public key under `bchnostr:wizardconnect-nip06`. No xpub is stored.
- The old `wizardconnect-session` localStorage entry from the upstream wallet panel is removed on startup because it stored xpubs.
- The pairing QR code is generated locally. The dapp does not send the pairing URI or xpub to an external QR service or operator server.
- The standard WizardConnect transport uses NIP-44 and NIP-59 over its configured relay (`wss://relay.riften.net` and `wss://relay.cauldron.quest`). Relay operators see the IP address, time and delivery keys; content is encrypted and they do not see xpubs or the Nostr private key.
