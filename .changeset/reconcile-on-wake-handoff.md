---
"@substrat-run/adapter-cloudflare": patch
---

A scope whose tenant is in shadow or live mode now hands the delivery broker its on-wake `provision-reconcile` ask right away. Before, the ask waited for the scope's next commit. In shadow, the comparison counted it as delivered by the drain alone until then (#3704).
