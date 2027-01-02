---
'@substrat-run/adapter-cloudflare': patch
---

With the egress gate on, each scope that runs in a facet has an isolate of its own, so a preview, a fork or a child scope of a tenant calls out as itself and never as the tenant's install.
