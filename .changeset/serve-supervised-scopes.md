---
'@substrat-run/cli': patch
---

`substrat serve` runs an entry that declares `substrat.entry.scopes: "supervised"`: it packages the scope facet from the app's own pins and binds it as `SCOPE_FACET` beside a Worker Loader as `SCOPE_LOADER`. `substrat push` still refuses such an entry.
