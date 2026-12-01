---
'@substrat-run/cli': patch
---

`substrat serve` serves the static files a push uploads (`runtimeNeeds.assets`, or an authored `wrangler.jsonc`'s `assets`) from the project's own directory, routed as the upload routes them, so a vertical keeping a `wrangler.jsonc` with assets now starts at all.
