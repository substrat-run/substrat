---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': minor
---

An erasure's receipt keeps the D1, KV, R2, Analytics Engine and queue bindings of the versions the scope has run (`earlierStorage`), and the receipt and the status name them with the app's other stores. `HostAdmin.versionsStorage` reads what storage up to 100 versions declare in one call.
