---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

The broker relay's scope ends (K-74, #3492): `relayScopeEnds(doors)` makes a relay's `exports`, `local` and `resume` from a host's own doors. A pushed event is read through the producer's own export read, applied through a pushed import that journals by event id and moves no watermark (so the pull path finds it a duplicate, and an event pushed ahead of an earlier one never makes the pull path skip that one), and a request's outcome is handed to its record operation, run as the system of the module the resume target names, under one idempotency key per request.
`SqliteScopeHost` and `CloudflareScopeHost` gain `deliverPushedToPeer` and `relayScopeDoors`; the Cloudflare host also `importPushedLocal`, over the ScopeDO's new `importPushed`. Nothing is wired in a deployment yet.
`ResumeTarget` now names its `module`. Contracts: `pushedImport`, `relayEventBody` and `relayResumeInput`.
`brokerRelayContractSuite` takes `{ scopes: true }` and a fixture's `scopes` (`setUpRelayScopes`, `relaySenderMod`, `relayReceiverMod`); `createRelayTestNetwork` gains `useEnds`. Both adapters run the suite once more over real scopes.
