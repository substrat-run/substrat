---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
---

A scope move's withdrawal is decided against the move's seal, its one point of no return. Before the seal a withdrawal wins, with the move under way too, and the scope stays in its own object. From the seal on it is refused as `sealed`: the move finishes, and a rollback is the way back. A withdrawal answers what happens.
