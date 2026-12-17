---
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
'@substrat-run/vertical-host': minor
'@substrat-run/adapter-cloudflare': minor
---

An app beside supervised scopes may run its own routes in their facet with `substrat.entry.routesFacet: true`, off by default: the generated entry imports no routes module, serves its door to the routes through handles pinned to the tenant, and runs the door module's hooks in the facet (`renderRoutesFacet`, `bridgedDoorOptions`, `localRoutesFacet`). `substrat push` packs the routes facet only for a platform that says it ships one, `--check` refuses it, and `substrat serve` binds it.
