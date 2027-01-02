---
'@substrat-run/contracts': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/vertical-host': patch
---

Platform staff can install a plugin inside an app's home scope, take it out and delete its data. The directory records it on the home scope (`scopes.plugins`, empty everywhere today), and every reconcile of the app puts it back. While a scope has a plugin's data it is neither deleted nor moved to another script, and a plugin cannot ask the platform for anything yet (D-84).
