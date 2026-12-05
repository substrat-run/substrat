---
'@substrat-run/adapter-sqlite': minor
---

`localRelayMesh` on `@substrat-run/adapter-sqlite/vertical-broker` (dev and test only) builds a broker per co-served app over the local relay router, each applying its subscribers' declared receiver policies (K-74); `SqliteScopeHost.registeredExportTypes()` names what an app exports.
