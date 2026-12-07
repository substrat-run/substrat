---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/contracts": minor
---

A process run that ends `done` keeps the ledger rows that name a person, and its end writes each step, approval and compensation to the outbox as `job.step-recorded` (who acted, never a step's memo; at most 32 per end, then a count of the rest), classified with the person it names, and under the trace of the call that started the run, which `ctx.jobs.start` now records on it.
