---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/router': minor
---

The router records how it read the route of each request it routes (a hostname that resolves to nothing is answered 404 and recorded nowhere, as before): `routeMode` (`off`, `compare` or `on`, and `off` when the read model is not bound) and `routeSource` (`memory`, `kv` or `directory`) on its request line, and as `ROUTER_REQUEST_POINT.routeMode` and `routeSource` (blobs 13 and 14) on its datapoint. A datapoint written before reads both as `''`. `createReadModelRouteResolver` takes an optional `observe` callback that is told each resolution, `RouteResolution` and `DIRECTORY_RESOLUTION` are exported from `/routing`, and `readModelRouteRead` now reports `memory` whenever the isolate answered without KV or the directory (the route's read-model entries already in memory, or a directory answer it remembered, which may be for a route KV does not hold), keeping `kv` for an answer that read Workers KV.
