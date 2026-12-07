---
'@substrat-run/adapter-cloudflare': minor
---

The directory cut-over (K-68 step 3e) can be decided by the registry: with `DIRECTORY_CUTOVER_AUTHORITY=registry` (off by default) a tenant's flip is asked of the registry first and the directory adopts it through the same gate, settling a refusal back in the registry; the parity read reports a want pending, refused or overridden.
