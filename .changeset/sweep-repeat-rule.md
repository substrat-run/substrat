---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

A schedule a scope cannot run (held, switched off, deferred, or failing the same way) no longer writes a sweep-run row on every pass: while the schedule's newest row says the same and is younger than twenty minutes (fifteen for a failure), the entry writes nothing, and any change, or a run that fired, is written at once.
