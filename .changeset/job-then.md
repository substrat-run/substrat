---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
---

A job can declare `then: '<job>'`: a run that ends done starts the next job's run for the same instance, with its result as the payload, in the transaction that wrote the end.
