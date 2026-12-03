---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

Say whether the tenant due index covers what the scheduled pass's handoff check rescues (K-69's safety net). A tenant's due-work object's `ensure` now reports what it held before the check (`heldEarliestAt`, `unarmed`) and the earliest of those rows once the check lowered any (`heldDueAt`), which a rescue is judged by, the index answers a read of given tenants' rows (`rows`), and `tenantDueCoverage` / `readTenantDueIndexRows` judge each rescued tenant `covered`, `late`, `missed` or `unread`. The control plane binds the index, and with `TENANT_DUE_INDEX_NOTES=on` (off by default) its objects note into it and each handoff site logs that reading; it moves no work.
