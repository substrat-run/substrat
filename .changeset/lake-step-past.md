---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/vertical-host': patch
'@substrat-run/contract-tests': patch
---

A scope whose whole batch of events the lake refused now ships the events behind them, and an event too large for one request is refused and counted instead of stopping its scope. The refused events stay in the outbox, unstamped. `readUndrainedEvents` takes an optional `offset` and says where it started.
