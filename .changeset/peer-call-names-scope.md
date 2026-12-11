---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/vertical-host": minor
"@substrat-run/cli": minor
"@substrat-run/router": minor
"@substrat-run/vertical-egress": patch
---

D-96: a peer call may name the scope it means (`scopeId` on `peerClient(...).invoke` and `door.peerAs`): an install of the target app in the caller's tenant, or a child scope under one. It reaches that scope or is refused with `not_found`, never another one. A caller bound to one install may name that install and the scopes under it.
