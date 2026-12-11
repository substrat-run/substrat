---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane-client": minor
---

D-94: a plugin a store owner installs from the studio gets a default hostname and a sign-in at the auth-server its store signs in at. `POST /internal/managed-client` takes an optional `place`, which lists the app beside its tenant's other places in the same transaction as its client, and a later delivery of the tenant's set leaves it listed. `studioInstall` answers `hostname` and `signsIn`. The reap of a plugin built for a scope removes its client and place at the tenant's own auth-servers too.
