---
"@substrat-run/dashboard": patch
---

Behind `DASHBOARD_SCOPE_ENTITLEMENTS`, off by default, the dashboard holds its `dashboard` and `invites` entitlements as a constant of its host instead of reading stored grants.
