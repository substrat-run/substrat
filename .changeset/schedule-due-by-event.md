---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A schedule may declare `due: 'event'` (#3540, K-69): the operation that creates its work writes when it is due with `ctx.scheduleDue`, every run clears that date and writes the next, and the scope's alarm runs it through the sweeper's new `runScopeDue`. Until it has run once under that form, and wherever the switch is off, its `cadence` decides as before. Behind the same switch as purges due by event (`SUBSTRAT_PURGE_DUE=event`, `purgeDue: 'event'`), off by default.
