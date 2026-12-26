---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The platform's calls to the transfer routes that carry a scope in pages (`export-page`, `export-changes`, `stage`, `stage-changes`, `restore-staged`, `load-marker`) are held by the supervisor like those of the other transfer routes: with the signed relay on, each is admitted only for the arguments it was signed for. The move between a scope and its facet is unchanged by this release.
