---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": patch
---

adapter-cloudflare: the egress gate takes an optional `tenantPolicy` port that narrows the declared hosts for the tenant its props name, and refuses with nothing sent when that tenant is unproven or the policy cannot be read; no deployment passes it.
control-plane-api: the packaged egress gate carries the tenant policy port.
