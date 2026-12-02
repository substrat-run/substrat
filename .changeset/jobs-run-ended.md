---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

A declared job run's end is a kernel-authored `job.run-ended` event on the scope's outbox (D-85), written in the same transaction as the write that ends the run, so a consumer hears each end exactly once and never of an end that rolled back. Its entity is the run (`job-run`), and its payload carries the module, job, instance, status, the definition version the run started in, its numeric counters and, on a failure, its last error, never the start payload. Only runs started through `ctx.jobs.start` announce an end. `jobStartContractSuite` holds both hosts to one event per end.
