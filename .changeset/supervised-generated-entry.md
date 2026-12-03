---
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
'@substrat-run/adapter-cloudflare': minor
---

A generated entry can serve its scopes through the platform's supervisor, with the app's modules running in a facet that has no network: declare `substrat.entry.scopes: "supervised"`. It is off by default, and an entry that declares nothing is rendered exactly as before. A supervised entry serves new scopes only: an object that already holds a scope is refused on every call. The facet module is derived from the provision module when the bundle is built (`renderScopeFacet`), and `scopeFacetCodeFrom` reads its bundle from `SCOPE_FACET`. `substrat push` does not ship the facet yet, so no deployed app can opt in.
