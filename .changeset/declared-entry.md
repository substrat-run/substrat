---
'@substrat-run/kernel': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
---

An app's declarations, for an entry whose scopes and routes all run as facets (Track B, scope-facets.md §9): kernel's `appDeclarationsOf` states a provision module's modules, roles, grants, settings and service roles as data, `declaredApp` reads them back, and a module's declaration now carries the event payloads it states; `renderEntry` writes them into a `scopes: "supervised"` entry with `routesFacet`, which imports no provision module, and `substrat entry` makes them with the kernel the app pins.
