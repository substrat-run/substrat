---
'@substrat-run/contracts': minor
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
---

A schedule run that went ok and did nothing is named in the run report's new `idleRuns` (its `runs` entries are unchanged), and a Durable Object scope files at most one sweep row per schedule per ten minutes for such runs; a failure, the first ok after one, a new version and a run that did something are filed at once.
