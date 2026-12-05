---
'@substrat-run/dashboard': patch
---

Separate the catalog's local bootstrap from its read. `ensureCatalog` makes the same writes in the same order, now from `builtinRegistration` and the pure `retirementWrites`. `catalogListing` lists a source through a `CatalogReader` that can only call `listVerticals`, and seeds nothing. No route uses it yet.
