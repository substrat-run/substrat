---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/kernel': minor
---

A control plane reaches its apps where `DISPATCH` and `WIRE_PLATFORM_KEY` are bound, no longer `PLATFORM_SECRET`: the tenant due-work objects (`reconcileOwnedByTenant`, `scopeCopyOwnedByTenant`) and edge health's message read the wire key.
