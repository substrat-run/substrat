---
'@substrat-run/control-plane-api': minor
---

A snapshot whose stores take more than one request can go on in a store job, behind `snapshotStoreJobs` (off by default): the fork stays unrouted with its stores staged until the call naming it finishes it (#2854).
