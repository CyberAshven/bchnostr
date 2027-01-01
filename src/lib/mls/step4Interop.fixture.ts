// Step 4 interop fixtures generated from the real client code:
// - OPTN Wallet commit 338145d3e2 (PR #49): mls.ts buildPaytacaMlsEvent and
//   mlsIdentityProof.ts buildAccountIdentityProofExtension.
// - Paytaca paytaca-app master 92a8cdd6b9: src/services/mls/nostr-transport.js
//   buildMlsNostrEvent and buildMlsKeyPackageEvent (wire bytes encoded with the
//   same ts-mls uint16 version/wireformat values: mls10=1, mls_key_package=5).
// Test keys only.
export const step4InteropFixture = {
  "alice_pubkey_hex": "4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa",
  "bob_pubkey_hex": "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
  "mls_message_b64": "AAEABQABAAEggOYVSl2uJq8ShyQp4BVu++LW4N1EZfOPi/8MBI+RizEgN0uDJ7bpjPlfqKBUv8tt/M7aWIT+LiMWXx4EAqnllwAgWDEYd3lT24kXLMUGheSx6jQXdMBdhb1UCu3NCSaVgH8AASCysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysgIAASYAAQACAAMABAAFAAYAB/AH8AjwCfAK8AvwDPAN8A7wD/AQ8BHwEgwqKkpKamoABvLuAAoIOjoAAgAIAAoGAAEAAtraAQAAAABrNrfPAAAAAGtMFh8AQED9cKU5do4NW071/Y3vM5ZklNKdmocHkb+9hhKAXX135UxAt22vJsaSSk2HgPJoeiP+9I60QeQ8NBgbCmqu4cMFAwAKAEBAsbXdvlXekfqrk74l0DxsX/jg/lux0/kh8I3tDzu6QsxbWuB0Bo5TUzuRSkf1vryKbGKvgbd4ZwPWLODhHvt7CQ==",
  "mls_message_hex": "00010005000100012080e6154a5dae26af12872429e0156efbe2d6e0dd4465f38f8bff0c048f918b3120374b8327b6e98cf95fa8a054bfcb6dfcceda5884fe2e23165f1e0402a9e5970020583118777953db89172cc50685e4b1ea341774c05d85bd540aedcd092695807f000120b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2020001260001000200030004000500060007f007f008f009f00af00bf00cf00df00ef00ff010f011f0120c2a2a4a4a6a6a0006f2ee000a083a3a00020008000a0600010002dada01000000006b36b7cf000000006b4c161f004040fd70a539768e0d5b4ef5fd8def33966494d29d9a870791bfbd8612805d7d77e54c40b76daf26c6924a4d8780f2687a23fef48eb441e43c34181b0a6aaee1c30503000a004040b1b5ddbe55de91faab93be25d03c6c5ff8e0fe5bb1d3f921f08ded0f3bba42cc5b5ae074068e53533b914a47f5bebc8a6c62af81b7786703d62ce0e11efb7b09",
  "optn_envelope": {
    "kind": 30078,
    "created_at": 1798834511,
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
    "content": "{\"name\":\"Paytaca MLS\",\"data\":{\"mlsKind\":30117,\"mlsMessage\":\"AAEABQABAAEggOYVSl2uJq8ShyQp4BVu++LW4N1EZfOPi/8MBI+RizEgN0uDJ7bpjPlfqKBUv8tt/M7aWIT+LiMWXx4EAqnllwAgWDEYd3lT24kXLMUGheSx6jQXdMBdhb1UCu3NCSaVgH8AASCysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysgIAASYAAQACAAMABAAFAAYAB/AH8AjwCfAK8AvwDPAN8A7wD/AQ8BHwEgwqKkpKamoABvLuAAoIOjoAAgAIAAoGAAEAAtraAQAAAABrNrfPAAAAAGtMFh8AQED9cKU5do4NW071/Y3vM5ZklNKdmocHkb+9hhKAXX135UxAt22vJsaSSk2HgPJoeiP+9I60QeQ8NBgbCmqu4cMFAwAKAEBAsbXdvlXekfqrk74l0DxsX/jg/lux0/kh8I3tDzu6QsxbWuB0Bo5TUzuRSkf1vryKbGKvgbd4ZwPWLODhHvt7CQ==\"}}"
  },
  "optn_proof": {
    "ciphersuite": 1,
    "mls_signature_public_key_hex": "2222222222222222222222222222222222222222222222222222222222222222",
    "extension_data_hex": "01000108074f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa00202222222222222222222222222222222222222222222222222222222222222222d83ddc08d832537b74e2d56be7837b3af3c53b316599f64e41764ca44f7bf6b3ba3c96ced255a82b2fd4e16b35415e1399307c8656f566e7a5c0b2d9c07ef546"
  },
  "paytaca_envelope": {
    "kind": 30078,
    "pubkey": "4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa",
    "created_at": 1798834511,
    "content": "{\"name\":\"Paytaca MLS Message\",\"data\":{\"mlsKind\":30117,\"mlsMessage\":\"AAEABQABAAEggOYVSl2uJq8ShyQp4BVu++LW4N1EZfOPi/8MBI+RizEgN0uDJ7bpjPlfqKBUv8tt/M7aWIT+LiMWXx4EAqnllwAgWDEYd3lT24kXLMUGheSx6jQXdMBdhb1UCu3NCSaVgH8AASCysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysgIAASYAAQACAAMABAAFAAYAB/AH8AjwCfAK8AvwDPAN8A7wD/AQ8BHwEgwqKkpKamoABvLuAAoIOjoAAgAIAAoGAAEAAtraAQAAAABrNrfPAAAAAGtMFh8AQED9cKU5do4NW071/Y3vM5ZklNKdmocHkb+9hhKAXX135UxAt22vJsaSSk2HgPJoeiP+9I60QeQ8NBgbCmqu4cMFAwAKAEBAsbXdvlXekfqrk74l0DxsX/jg/lux0/kh8I3tDzu6QsxbWuB0Bo5TUzuRSkf1vryKbGKvgbd4ZwPWLODhHvt7CQ==\"}}",
    "tags": [
      [
        "d",
        "paytaca:mls-msg:30117:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc:8f865cbf-b7ef-41e8-9060-5284c120b270"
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
        "4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
      ],
      [
        "p",
        "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"
      ]
    ]
  },
  "paytaca_key_package_event": {
    "kind": 30078,
    "pubkey": "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
    "created_at": 1798834511,
    "content": "{\"name\":\"Paytaca MLS KeyPackage\",\"data\":{\"mlsKeyPackage\":\"AAEABQABAAEggOYVSl2uJq8ShyQp4BVu++LW4N1EZfOPi/8MBI+RizEgN0uDJ7bpjPlfqKBUv8tt/M7aWIT+LiMWXx4EAqnllwAgWDEYd3lT24kXLMUGheSx6jQXdMBdhb1UCu3NCSaVgH8AASCysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysgIAASYAAQACAAMABAAFAAYAB/AH8AjwCfAK8AvwDPAN8A7wD/AQ8BHwEgwqKkpKamoABvLuAAoIOjoAAgAIAAoGAAEAAtraAQAAAABrNrfPAAAAAGtMFh8AQED9cKU5do4NW071/Y3vM5ZklNKdmocHkb+9hhKAXX135UxAt22vJsaSSk2HgPJoeiP+9I60QeQ8NBgbCmqu4cMFAwAKAEBAsbXdvlXekfqrk74l0DxsX/jg/lux0/kh8I3tDzu6QsxbWuB0Bo5TUzuRSkf1vryKbGKvgbd4ZwPWLODhHvt7CQ==\"}}",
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
  "paytaca_key_package_leaf_signature_hex": "583118777953db89172cc50685e4b1ea341774c05d85bd540aedcd092695807f",
  "paytaca_key_package_credential_hex": "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"
};
