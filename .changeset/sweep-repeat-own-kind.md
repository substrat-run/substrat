---
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/contract-tests": patch
---

A schedule's failure and its scope's pulse no longer break each other's repeat hold: a failure is compared with the schedule's newest run and a pulse with its newest pulse (`SWEEP_REPEAT.newestWhere`).
