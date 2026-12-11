---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

`DELETE /tenants/:t/connections/:id/bindings/:scope` and `substrat connection unbind` take one app off a shared connection, leaving the connection and its other apps.
