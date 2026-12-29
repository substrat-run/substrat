---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

A subject erasure keeps a routed connector delivery: its event payload is emptied as the outbox row's is, and the delivery goes on without the event payload, with no text about it kept.
