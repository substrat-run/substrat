---
'@substrat-run/contracts': minor
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
---

A schedule run that went ok and did nothing is marked `idle`, and a Durable Object scope files at most one sweep row per schedule per ten minutes for such runs, counting the rest (`runs`, `firstAt`).
