---
'@substrat-run/contracts': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
---

An app-defined connector's webhook route reads the one connection its id names, not every connection of the tenant (#4806). `listConnections` takes a `connectionId` filter on both adapters.
