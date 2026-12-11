---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/router": patch
"@substrat-run/control-plane": patch
---

The store envelope's version 1 is gone (K-67): a store call always names its actor. Contracts signs, parses and verifies version 2 alone (`SCOPE_STORE_ENVELOPE_VERSION` is `2`, and `issueScopeStoreEnvelope` requires `actor`), and both store entries refuse a version 1 call as malformed. `STORE_CALLER_ENVELOPE_V2_SCRIPT` (router), `STORE_PLATFORM_ENVELOPE_V2_SCRIPT` and `STORE_ENVELOPE_MIN_SCRIPT` (control plane) are no longer read. Removed from contracts: `SCOPE_STORE_ENVELOPE_VERSIONS`, `ScopeStoreEnvelopeVersion`, `STORE_SETTING_ALL`, `storeSettingSelects` and the `v` option. Removed from control-plane-api: `envelopeMin`, `envelopeV2Script` and `envelopeMinScript`.
