---
'@substrat-run/vertical-host': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
'@substrat-run/adapter-cloudflare': minor
---

vertical-host: `worldDeclarationOf` states a world module's cast as JSON with whether it has a `build`, `readWorldDeclaration` reads it back, and `routesWorldBuild` runs the `build` in the routes facet of the tenant being seated; `workerDoor` takes it as `worldBuild` (25d A).
model-emit: an entry whose scopes and routes all run as facets holds the world as that data and imports no world module, so it imports none of the app's modules; `renderRoutesFacet` serves the world's `build`.
cli: `substrat entry` has the app's own vertical-host make that data for such an entry, and the routes facet it packages carries the world module.
adapter-cloudflare: the routes facet's `RoutesHooks` entrypoint serves `worldBuild`, over a world handed as `routesWorldTarget`.
