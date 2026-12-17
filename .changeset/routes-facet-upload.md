---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': patch
---

A release whose scopes are supervised may carry its routes as a routes facet: behind the control plane's own `routesFacets` switch, off by default, the uploader puts the platform's routes module in front of the app's entry, which hands each routed request to the routes facet with the tenant pinned before any of the app's code runs (`platformRoutesFacetDecision`, `registerRoutesDoor`, `routesFacetHooksFrom`, contracts' `./routes-dispatch`). The door's own paths (`ROUTES_DOOR_PATHS`) never reach the routes, and a request handed on keeps the platform's records of it.
