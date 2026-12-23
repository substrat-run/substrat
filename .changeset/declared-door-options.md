---
'@substrat-run/vertical-host': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
'@substrat-run/adapter-cloudflare': minor
---

vertical-host: `doorDeclarationOf` states a door module's options as JSON, each hook marked for the routes facet, and `readDoorDeclaration` reads it back for `bridgedDoorOptions` (25d A).
model-emit: an entry whose scopes and routes all run as facets holds the door module's options as that data and imports no door module; it refuses a host module, whose `configureHost` is code; its declared hooks and roles now typecheck.
cli: `substrat entry` has the app's own vertical-host make that data for such an entry.
adapter-cloudflare: the scope supervisor reads its facet's exit to the egress gate by the platform's name alone (`SubstratFacetEgress`); the `egressEntrypoint` option, which let an app's entry name another export, is removed.
