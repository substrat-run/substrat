---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
---

An app that owns its people can take a call another app makes for one of them (D-96). `workerDoor` takes `delegations`, and `substrat entry` writes it for an app whose modules delegate to another app on the `peer` channel; that app must be in `substrat.calls` and admitted in `peers`. The person is who the receiving app's own directory knows, and the call can only read: `getScope`'s `delegation.readOnly` makes both hosts refuse and roll back an operation that changed a row.
