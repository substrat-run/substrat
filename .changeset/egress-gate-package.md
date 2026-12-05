---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

The egress gate, packaged for no upload yet: contracts gains a zod-free `./egress-gate` subpath (`matchesOutboundHost` moved unchanged into a module that imports nothing), the gate imports through it, and the platform entry emitter builds it into a self-contained module that exports `defineEgressGate` alone.
