---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

Process v1 holds on every host (K-77): a write a process's hold admitted fails the process at its next step, and a process that holds nothing has a deadline. The resume switch that held both back is removed: `PROCESS_RESUME_BINDING` and `PROCESS_RESUME_ON` are no longer exported, `SqliteScopeHostOptions.processResume` and the uploader's `processResume` option are gone, and a scope no longer reads `SUBSTRAT_PROCESS_RESUME`.
