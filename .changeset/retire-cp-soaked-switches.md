---
"@substrat-run/control-plane": patch
"@substrat-run/adapter-cloudflare": patch
---

The control plane no longer reads `MANAGED_TENANT_USAGE`, `PASS_APPLICATION_RESTORE` or `VERTICAL_PURGE_DUE`: each held its final value in production past its soak, so managed-tenant usage, the pass-box application restore and due-by-event schedules are simply on. The adapter's doc comments say where `SUBSTRAT_PURGE_DUE` now comes from.
