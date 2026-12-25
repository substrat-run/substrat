---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/vertical-host': minor
'@substrat-run/cli': minor
'@substrat-run/dev-issuer': minor
'@substrat-run/router': patch
'@substrat-run/vertical-egress': patch
'@substrat-run/control-plane': patch
---

A peer call can name the contract it uses and one of its members instead of the app (`door.peerAs(c, { contract }, member, input)`): the directory resolves it through the install's binding for that contract and maps the member to the operation the bound install offers it through. The local broker, `devDelegate` and `substrat serve --peer` resolve it the same way. An entry may keep refresh tokens when its model uses a contract, with no app in `substrat.dependencies`.
