---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/router': minor
---

The router records how it read each request's route: `routeMode` (`off`, `compare` or `on`, and `off` when the read model is not bound) and `routeSource` (`memory`, `kv` or `directory`) on its request line, and as `ROUTER_REQUEST_POINT.routeMode` and `routeSource` (blobs 13 and 14) on its datapoint. A datapoint written before reads both as `''`. `createReadModelRouteResolver` takes an optional `observe` callback that is told each resolution, `RouteResolution` and `DIRECTORY_RESOLUTION` are exported from `/routing`, and `readModelRouteRead` now reports `memory` when the route's entries were all already in the isolate's memory, keeping `kv` for an answer that read Workers KV.
