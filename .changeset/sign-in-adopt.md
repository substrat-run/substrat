---
'@substrat-run/control-plane-api': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
---

`POST /sign-in-records/adopt` records, for an app's scopes with no sign-in record, the sign-in each instance already holds (K-67): read from the instance, dry unless `apply: true`, nothing delivered.
`HostAdmin.beginScopeSignIn` takes `{ unrecorded: true }`: the hold is refused, and nothing cleared, while the scope has a record.
