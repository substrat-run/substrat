---
'@substrat-run/vertical-host': minor
'@substrat-run/adapter-cloudflare': minor
---

An app's routes in a loaded isolate, its door (Track B, RFC §6.4): vertical-host's `routesFacetDispatch`, `RoutesDoorCalls` and `pinnedNodeFor` on the new `./routes-door` subpath, and `routesThrough` and `routesFacetApp` on `./routes-facet`; the adapter's door handle `defineRoutesDoor`, which `loadRoutesFacet` now binds as `SUBSTRAT_DOOR`. Nothing calls them yet.
