---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
---

The router's client geo headers (`x-substrat-geo-country`, `-region`, `-continent`) are listed in `WIRE_UNSIGNED_HEADERS` as carrying no authority, so the platform entry hands each one on, in the form the router writes it, when a signed envelope alone admits a route: a vertical keeps its geo in `signed-only`. Contracts gains the `./routed-geo` subpath, which imports nothing, for bundles that must stay small.
