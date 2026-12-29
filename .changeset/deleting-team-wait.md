---
'@substrat-run/control-plane-api': minor
---

`GET /platform/retention` also says how many days a team marked for deletion waits before the sweep reaps it (`deletedTenantDays`, `null` when no window is set); the console's team view and list say what a deleting team is waiting for.
