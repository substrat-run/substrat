---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

K-68: the admin log can be narrowed to one app (`AuditLogFilter.vertical`, `GET /admin-log?vertical=`). A scope's lifecycle rows carry its app, so `?vertical=<app>&action=provisionScope` answers what was installed of the app and when, and the app's other rows say what happened to each install. Both adapters read it on a new partial index, `_substrat_admin_log_vertical (vertical, id) WHERE vertical IS NOT NULL`. Where `DIRECTORY_LAKE_READS` reads the admin log from the lake before its window, the same filter is applied to the lake's rows, which hold the app in the stored row; the contract suite `adminLogAppSuite` holds both adapters to it.
