---
"@substrat-run/adapter-cloudflare": minor
---

A supervised scope's facet now gets the platform's switches with each call and reaches the platform through its supervisor: the drain kick, its delivery broker and the sweeper's purge run, each pinned to the scope's own tenant and object. The platform secret stays in the supervisor. Scope work and the control plane's reads stay off in a facet.
