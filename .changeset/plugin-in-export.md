---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
---

A tenant's export and a scope's export hold the data of each plugin inside the app, as a dump of its own (`inside`), and a tenant's is no longer refused for it (D-84).
