---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The transfer routes that carry a scope in pages (`export-page`, `export-changes`, `stage`, `stage-changes`, `restore-staged`, `load-marker`) are held by the supervisor like the other transfer routes: with the signed relay on, each reaches the scope only with the control plane's signed call, for the arguments it was signed for.
