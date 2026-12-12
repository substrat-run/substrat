---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
---

`appDependenciesOf` is the one reader of what an app depends on (D-89): the apps it calls, where it takes its people from, the events it consumes, who may act for a person in it and the capabilities it needs, read the same whether the app wrote `dependencies` or the declarations it replaces. `callsOfManifestJson` and `peopleOfManifestJson` read through it.
