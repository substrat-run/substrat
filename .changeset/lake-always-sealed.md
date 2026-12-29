---
'@substrat-run/kernel': minor
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

**Breaking for a self-hosted host with an `eventSink`.** The event drain now always seals personal data before it reaches the sink. `sealEventPayloads` is gone from `runPlatformSweep` and `drainScopeEvents`, with nothing in its place: leaving it unset used to ship those payloads in the clear.

- **Give the host a `secretBox`** (`webCryptoSecretBox(id, key)`) if it has none. Without one, a scope stops shipping at the first batch that carries personal data. Its events wait in the outbox, which grows meanwhile. None is lost, and they ship, sealed, once the key is there.
- **Your sink receives `{ __sealed: { keyId, ciphertext } }`** as the payload of an event with personal data. `HostAdmin.openSubjectPayloads` opens it, until the person is erased.
- `LakeSealAnswer` no longer has `seal: 'off'`.
