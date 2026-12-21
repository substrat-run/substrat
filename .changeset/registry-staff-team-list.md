---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

K-68 step 3f (B3): the registry's tenant summary carries when a tenant entered `deleting`, and with `fleetListsFrom: 'registry'` (`DIRECTORY_FLEET_LISTS=registry` in the control plane, off by default) the staff team list `GET /tenants` reads that summary instead of the directory's copy, saying when its rows were true (`asOf`, `consistency: 'eventual'`).
