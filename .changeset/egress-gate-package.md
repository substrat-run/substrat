---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

The egress gate, packaged for no upload yet: contracts gains zero-import `./egress-gate` and `./outbound-match` subpaths (`matchesOutboundHost` moved unchanged into a module that imports nothing, still re-exported where it was), the gate imports through it, and the platform entry emitter builds it into a self-contained module that exports `defineEgressGate` alone.
