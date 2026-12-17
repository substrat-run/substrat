---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

An app's routes facet reaches the network only through the platform's egress gate, behind the scope facet's switch (off everywhere), through an exit (`SubstratRoutesEgress`) that writes the asserted tenant as the claim over whatever the routes wrote.
