---
'@substrat-run/adapter-cloudflare': patch
---

A permission projection that does not reach a tenant's scopes writes a `substrat.projection-failed` line to the worker's log, with ids and error codes only, whatever made the write it follows. The error is thrown as before.
