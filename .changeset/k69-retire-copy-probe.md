---
'@substrat-run/adapter-cloudflare': minor
---

The copy probe is retired (K-69, #3540): `scopeCopyOwnerTenants`, `scopeCopyProbeOf` and `scopeCopySelectorSeen` are no longer exported, and `ScopeCopyOwnerEnv` loses `SCOPE_COPY_OWNER_TENANTS` and `SCOPE_COPY_OWNER_PROBE`. Every tenant's copy cleanup runs from its own alarm, so they no longer choose anything.
