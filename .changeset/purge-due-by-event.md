---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A purge schedule of `trash: { purgeAfterDays }` can be due by its trashed rows rather than an hourly pass (#3540, K-69): a scope arms its one alarm for its earliest due row, and the alarm asks its sweeper to run that scope's purges. Behind `SUBSTRAT_PURGE_DUE=event` (bound at upload from `VERTICAL_PURGE_DUE`) and the pure host's `purgeDue: 'event'`, off by default.
