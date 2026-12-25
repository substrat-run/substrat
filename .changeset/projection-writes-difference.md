---
'@substrat-run/adapter-cloudflare': patch
---

A scope's permission projection writes only what changed: an unchanged fan-out or reconcile writes no row, instead of rewriting every tenant tuple, role, identity link, entitlement and sealing key.
