---
'@substrat-run/adapter-sqlite': minor
'@substrat-run/kernel': minor
'@substrat-run/contract-tests': minor
---

Signals for reads on the node host: `new SqliteScopeHost({ readSignals: true })` watches its own connections and answers `watchReads` with a socket for the runtime to attach. Off by default; one process only. The read-signals suite's fixture says whether its host reads grants from outside (`grantsOutside`).
