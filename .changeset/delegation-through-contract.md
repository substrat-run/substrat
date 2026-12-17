---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/vertical-host": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/model-emit": minor
"@substrat-run/dev-issuer": minor
"@substrat-run/cli": minor
---

A delegation may name a contract the app offers instead of an app (`{ contract, permissions, channels: ['peer'] }`, D-89): whichever install a tenant binds to the app for that contract may act for a person there with those keys, and no other. The door hands the keys on as `bound`, and both scope hosts count them only once they find the calling install bound for the contract (`delegationThroughBindings`); the dashboard delivers the grant to each bound install (`GET /tenants/:t/scopes/:s/contract-bindings-to`), and `PERMISSIONS.md` names the row by its contract.
