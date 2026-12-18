---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

K-70: an outside connector release keeps its own record (`outside_connector_releases`): its newest upload and its newest approval or revoke, caught up from each admin row in the unit that writes it, on every start and after a restore. A live approval, a provider's current release, the catalog's providers and a repeat upload are read from it (`HostAdmin.outsideConnectorReleases`), so none lapses with the admin log's window.
