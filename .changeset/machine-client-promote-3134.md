---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

An app's declared issuer scopes (`substrat.issuerScopes`) are now part of its permission surface. `substrat push` carries them in the registry the permission digest covers, and the control plane refuses a push whose declaration and registry copy disagree, so a version that adds or drops a scope cannot be promoted without the permission acknowledgement. The promote diff names each scope gained or lost, in `substrat promote`, the dashboard's promote dialog, Permissions tab and release ledger, and the console. A promote or rollback that moves the scopes settles the machine client of every install it moved in the same request, so a narrowing is taken from the client at once; the answer reports it as `machineClients`. An app that declares issuer scopes needs this CLI to push.
