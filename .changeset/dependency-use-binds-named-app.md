---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

A contract use that a `substrat.dependencies` entry names binds only to an install of that app, and a push that names a bound use under another app is refused. `appContractsOfManifestJson` returns the app each named use goes with, as `usedWith`.
