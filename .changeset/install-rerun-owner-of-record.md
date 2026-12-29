---
'@substrat-run/control-plane-api': patch
'@substrat-run/vertical-host': patch
---

Running an install again for a scope in use now needs the app's owner of record, the install route takes only a scope recorded for that app, a rebind leaves data behind only for a scope still provisioning, and a refused reconcile says what to do.
