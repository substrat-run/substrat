---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

A container job declares `maxConcurrent` (1 to 50, five when it names none): a pass with no free slot in its scope waits without an attempt. Every job drive seats the job keys its modules declare before a pass runs, so a scope that gained a job on a promote no longer refuses its passes until it is reconciled (#3823, K-86).
