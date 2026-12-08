---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

A supervised scope's facet can reach the internet through the egress gate, behind a setting that is off by default, and the gate reads a claimed tenant for its rate limit and log line alone.
