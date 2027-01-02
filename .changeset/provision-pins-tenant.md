---
'@substrat-run/adapter-cloudflare': patch
---

A new scope that runs in a facet can call the internet through the egress gate from its very first invocation: its provision now pins its tenant, where the first invocation did before.
