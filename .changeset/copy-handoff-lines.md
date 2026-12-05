---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane': patch
---

Each copy-ledger write logs what the directory saw of the copy selectors, and a tenant's object logs a copies handoff that none of its own selectors matches (`scopeCopySelectorSeen`).
