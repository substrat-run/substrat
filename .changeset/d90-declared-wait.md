---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
---

An operation can declare `waits: { job }` (D-90): its route waits for the process it starts and answers 200 with its result and the run's final status, or 202 with the run's status address `GET /api/runs/{runId}`, which the person who started it, or one holding the job's start key on the entity it holds, reads.
