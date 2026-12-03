---
"@substrat-run/adapter-cloudflare": minor
---

K-68 (directory split), step 3e: `ControlPlaneDO.directoryTenantCutoverParity` gives one tenant's standing in the registry-against-directory cut-over parity — `parity`, `record-pending` (the flip is not recorded yet), `no-evidence` (neither side holds a flag or a record, with whether the directory knows the tenant at all), or `drift` — with both sides' rows. The fleet page lists drift only, so it could not tell a tenant in parity from one with nothing to compare. It reads both sides and writes neither, runs only when asked, and changes no dispatch.
