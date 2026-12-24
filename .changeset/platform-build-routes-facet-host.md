---
"@substrat-run/cli": minor
"@substrat-run/builder": patch
---

A platform build can build a release whose routes run in their facet, or that runs on the platform's own host, but only when it is told the plane ships each one. `entryVerdict` has its own `platformHost` option, so a build told only about the routes facet still refuses a release on the host. In the builder, `ROUTES_FACETS` and `PLATFORM_HOST` are set beside `SCOPE_FACETS`, and in no environment (RFC §6.4).
