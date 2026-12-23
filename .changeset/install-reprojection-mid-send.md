---
"@substrat-run/adapter-cloudflare": patch
---

A forced re-projection of a tenant's installs that arrives while the tenant's object is already sending them is no longer lost: it stays due, and the next pass sends every app it asked for.
