---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/vertical-host': patch
---

A plugin inside an app has its data copied before staff delete it, for 30 days, and staff can list its copies and load one back. One load runs at a time. Everybody erased since the copy is erased in it again before the plugin opens (D-84). `/internal/plugins/export` is now a POST that names the home scope.
