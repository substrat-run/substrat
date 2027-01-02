---
'@substrat-run/contracts': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
---

The directory records the plugins inside an app on the app's home scope (`scopes.plugins`, empty everywhere today). While it records one, the scope is neither reaped nor moved to another script. No caller writes that record through an app's settings (D-84).
