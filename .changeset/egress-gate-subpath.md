---
'@substrat-run/adapter-cloudflare': minor
---

The egress gate is exported from its own `./egress-gate` subpath, so the platform's egress worker can deploy it without the rest of the adapter.
