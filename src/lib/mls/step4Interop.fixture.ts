// Step 4 interop fixtures generated from actual client code:
// - OPTN Wallet 338145d3e219d2f843481d2cc4ac63649d4d9259 (PR #49):
//   generateMlsKeyPackage, buildKind443, buildPaytacaMlsEvent and
//   buildAccountIdentityProofExtension. The generator ran against the local
//   tree at 828b5f6c2705ecf271860bc5cdaf9070c2426e89, where these functions
//   are unchanged from 338145d3e2.
// - Paytaca paytaca-app master 92a8cdd6b9: src/services/mls/key-package.js and
//   context.js (with official ts-mls 1.6.2) generated the KeyPackage, and
//   src/services/mls/nostr-transport.js buildMlsKeyPackageEvent and
//   buildMlsNostrEvent wrapped it. The Paytaca fixture has the real 64-byte
//   hex-text credential.
// Test keys only.
export const step4InteropFixture = {
  "optn": {
    "pubkey_hex": "d99fe0fa4c0b535453e8eaf3d2c116d6e4448fed2d7d654d9b76fb02d41a84af",
    "key_package_event": {
      "kind": 443,
      "created_at": 1798836778,
      "content": "00010005000100012060550dc4f49d085865b31b9c75114cf47f7b81ec4441f6f654d9b030fc54f733206e7cacdde44c932d808f3228c4b796a35311a0dc7c0425edec8a71289b0a73482072383015933d5401d1f7d6cef8a873a0cc8bcb00af11fd4f2405d4884eb03ed0000120d99fe0fa4c0b535453e8eaf3d2c116d6e4448fed2d7d654d9b76fb02d41a84af020001260001000200030004000500060007f007f008f009f00af00bf00cf00df00ef00ff010f011f0120a7a7a0006f2ee000af2f1040008000a0c000100028a8a9a9adadaeaea01000000006b36c0aa000000006b4c1efa408bf2f140870100010807d99fe0fa4c0b535453e8eaf3d2c116d6e4448fed2d7d654d9b76fb02d41a84af002072383015933d5401d1f7d6cef8a873a0cc8bcb00af11fd4f2405d4884eb03ed066773ae5650a8650f25cb647f82ca58686395751200f0356b8dafab6947375b40756af6ac07768142fffa05de8331f42ae67f4bf0519e129e5049f60b0b266cf404072888de79bb750ca32964e859931ccf853f4bb263bb1bead60d15c83ca955aeff592fb8088aee119a78d5ad2f4bd8f415854f14cc2d97a98c4deb68d932bda0c03000a00404081b31306f44fc8d5168dd50be094576d1e9169d7ec5c0d933aad3a710019754232bd16e9dd39e856649724b0f67ea5bc380dadd07397092fb24aaeb0ee32610e",
      "tags": [
        [
          "mls_protocol_version",
          "1.0"
        ],
        [
          "ciphersuite",
          "0x0001"
        ],
        [
          "mls_extensions",
          "0x0006",
          "0xf2ee",
          "0x000a",
          "0xf2f1"
        ],
        [
          "relays",
          "wss://relay.paytaca.com"
        ],
        [
          "-"
        ]
      ],
      "pubkey": "d99fe0fa4c0b535453e8eaf3d2c116d6e4448fed2d7d654d9b76fb02d41a84af",
      "id": "ee05a38fb0526945ec34b4caba089d423f1c1d4c84d031aa7a1b9b5581082b97",
      "sig": "4ce1dc0c30ab001f091f00a2af8fd593fc574e5d1204be91baa8415cd8768ab26d61f336bc7b12169d245ea0f19c54a16d93d8452e6342e59047a1c23bf80034"
    },
    "envelope": {
      "kind": 30078,
      "created_at": 1798836778,
      "tags": [
        [
          "d",
          "paytaca:mls:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc:30117"
        ],
        [
          "h",
          "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
        ],
        [
          "r",
          "room-step4-test"
        ],
        [
          "k",
          "30117"
        ]
      ],
      "content": "{\"name\":\"Paytaca MLS\",\"data\":{\"mlsKind\":30117,\"mlsMessage\":\"AAEABQABAAEgYFUNxPSdCFhlsxucdRFM9H97gexEQfb2VNmwMPxU9zMgbnys3eRMky2AjzIoxLeWo1MRoNx8BCXt7IpxKJsKc0ggcjgwFZM9VAHR99bO+KhzoMyLywCvEf1PJAXUiE6wPtAAASDZn+D6TAtTVFPo6vPSwRbW5ESP7S19ZU2bdvsC1BqErwIAASYAAQACAAMABAAFAAYAB/AH8AjwCfAK8AvwDPAN8A7wD/AQ8BHwEgp6egAG8u4ACvLxBAAIAAoMAAEAAoqKmpra2urqAQAAAABrNsCqAAAAAGtMHvpAi/LxQIcBAAEIB9mf4PpMC1NUU+jq89LBFtbkRI/tLX1lTZt2+wLUGoSvACByODAVkz1UAdH31s74qHOgzIvLAK8R/U8kBdSITrA+0GZ3OuVlCoZQ8ly2R/gspYaGOVdRIA8DVrja+raUc3W0B1avasB3aBQv/6Bd6DMfQq5n9L8FGeEp5QSfYLCyZs9AQHKIjeebt1DKMpZOhZkxzPhT9LsmO7G+rWDRXIPKlVrv9ZL7gIiu4RmnjVrS9L2PQVhU8UzC2XqYxN62jZMr2gwDAAoAQECBsxMG9E/I1RaN1QvglFdtHpFp1+xcDZM6rTpxABl1QjK9FundOehWZJcksPZ+pbw4Da3Qc5cJL7JKrrDuMmEO\"}}"
    },
    "envelope_mls_message_b64": "AAEABQABAAEgYFUNxPSdCFhlsxucdRFM9H97gexEQfb2VNmwMPxU9zMgbnys3eRMky2AjzIoxLeWo1MRoNx8BCXt7IpxKJsKc0ggcjgwFZM9VAHR99bO+KhzoMyLywCvEf1PJAXUiE6wPtAAASDZn+D6TAtTVFPo6vPSwRbW5ESP7S19ZU2bdvsC1BqErwIAASYAAQACAAMABAAFAAYAB/AH8AjwCfAK8AvwDPAN8A7wD/AQ8BHwEgp6egAG8u4ACvLxBAAIAAoMAAEAAoqKmpra2urqAQAAAABrNsCqAAAAAGtMHvpAi/LxQIcBAAEIB9mf4PpMC1NUU+jq89LBFtbkRI/tLX1lTZt2+wLUGoSvACByODAVkz1UAdH31s74qHOgzIvLAK8R/U8kBdSITrA+0GZ3OuVlCoZQ8ly2R/gspYaGOVdRIA8DVrja+raUc3W0B1avasB3aBQv/6Bd6DMfQq5n9L8FGeEp5QSfYLCyZs9AQHKIjeebt1DKMpZOhZkxzPhT9LsmO7G+rWDRXIPKlVrv9ZL7gIiu4RmnjVrS9L2PQVhU8UzC2XqYxN62jZMr2gwDAAoAQECBsxMG9E/I1RaN1QvglFdtHpFp1+xcDZM6rTpxABl1QjK9FundOehWZJcksPZ+pbw4Da3Qc5cJL7JKrrDuMmEO",
    "proof": {
      "ciphersuite": 1,
      "mls_signature_public_key_hex": "72383015933d5401d1f7d6cef8a873a0cc8bcb00af11fd4f2405d4884eb03ed0",
      "extension_data_hex": "0100010807d99fe0fa4c0b535453e8eaf3d2c116d6e4448fed2d7d654d9b76fb02d41a84af002072383015933d5401d1f7d6cef8a873a0cc8bcb00af11fd4f2405d4884eb03ed069272566b25a418bf16459e9c6f3969f8dcc94a181dd6fb627e2af73954b9a5c19ae9b28fff4be98723952c72808f2ddcc3a846f630e6699f4ba453f74b290c2"
    }
  },
  "paytaca": {
    "pubkey_hex": "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
    "key_package_event": {
      "kind": 30078,
      "pubkey": "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
      "created_at": 1798836778,
      "content": "{\"name\":\"Paytaca MLS KeyPackage\",\"data\":{\"mlsKeyPackage\":\"AAEABQABAAEg1H73rl3Y5nkdvvhDzaI5+ox9KU3mlC/ToWE3aha0bTMgoAowvPtguGZNZUFAyR+rXuB0AiY/xiLs6a1ds8RRJRUgxoImN8fTEOxXYnvgC6JZ0lN0n0qvZERwz/vlOjX3MkIAAUBAYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMgIAASYAAQACAAMABAAFAAYABwBNAE4ATwBQAFEAUgBTAFQAVQBWAFcAWALy7gIAAgQAAQACAQAAAAAAAAAAf/////////8AQECJODaM91HnM4cmgKwY0n7nU7+1qrHRTrH90H7swVtYIaxv6o8KMC1pe+pKRW7XNYcfT8kL7vSlreHji4ApA/oHAEBA4lNRkCGU0BSYOLURt1YYABV4KCs6hQcN6+8+5+70kEMoUlwJwCzh6tlcCwlvaEHaX5bQ78PMIyC99nz8b8AYAg==\"}}",
      "tags": [
        [
          "d",
          "paytaca:mls-kp"
        ],
        [
          "p",
          "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"
        ]
      ]
    },
    "key_package_leaf_signature_hex": "c6822637c7d310ec57627be00ba259d253749f4aaf644470cffbe53a35f73242",
    "key_package_credential_text": "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
    "envelope": {
      "kind": 30078,
      "pubkey": "d99fe0fa4c0b535453e8eaf3d2c116d6e4448fed2d7d654d9b76fb02d41a84af",
      "created_at": 1798836778,
      "content": "{\"name\":\"Paytaca MLS Message\",\"data\":{\"mlsKind\":30117,\"mlsMessage\":\"AAEABQABAAEg1H73rl3Y5nkdvvhDzaI5+ox9KU3mlC/ToWE3aha0bTMgoAowvPtguGZNZUFAyR+rXuB0AiY/xiLs6a1ds8RRJRUgxoImN8fTEOxXYnvgC6JZ0lN0n0qvZERwz/vlOjX3MkIAAUBAYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMgIAASYAAQACAAMABAAFAAYABwBNAE4ATwBQAFEAUgBTAFQAVQBWAFcAWALy7gIAAgQAAQACAQAAAAAAAAAAf/////////8AQECJODaM91HnM4cmgKwY0n7nU7+1qrHRTrH90H7swVtYIaxv6o8KMC1pe+pKRW7XNYcfT8kL7vSlreHji4ApA/oHAEBA4lNRkCGU0BSYOLURt1YYABV4KCs6hQcN6+8+5+70kEMoUlwJwCzh6tlcCwlvaEHaX5bQ78PMIyC99nz8b8AYAg==\"}}",
      "tags": [
        [
          "d",
          "paytaca:mls-msg:30117:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc:058f0055-f2a0-41e5-8829-70a491470532"
        ],
        [
          "h",
          "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
        ],
        [
          "r",
          "room-step4-test"
        ],
        [
          "p",
          "d99fe0fa4c0b535453e8eaf3d2c116d6e4448fed2d7d654d9b76fb02d41a84af"
        ],
        [
          "p",
          "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"
        ]
      ]
    },
    "envelope_mls_message_b64": "AAEABQABAAEg1H73rl3Y5nkdvvhDzaI5+ox9KU3mlC/ToWE3aha0bTMgoAowvPtguGZNZUFAyR+rXuB0AiY/xiLs6a1ds8RRJRUgxoImN8fTEOxXYnvgC6JZ0lN0n0qvZERwz/vlOjX3MkIAAUBAYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMmIyYjJiMgIAASYAAQACAAMABAAFAAYABwBNAE4ATwBQAFEAUgBTAFQAVQBWAFcAWALy7gIAAgQAAQACAQAAAAAAAAAAf/////////8AQECJODaM91HnM4cmgKwY0n7nU7+1qrHRTrH90H7swVtYIaxv6o8KMC1pe+pKRW7XNYcfT8kL7vSlreHji4ApA/oHAEBA4lNRkCGU0BSYOLURt1YYABV4KCs6hQcN6+8+5+70kEMoUlwJwCzh6tlcCwlvaEHaX5bQ78PMIyC99nz8b8AYAg=="
  }
};
