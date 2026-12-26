---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

A table with generated columns (VIRTUAL or STORED) is exported and copied as the columns it stores, and a restore computes the generated ones again; a dump that names them still loads.
