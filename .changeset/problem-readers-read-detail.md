---
'@substrat-run/app-client': patch
'@substrat-run/cli': patch
'@substrat-run/model-emit': patch
'@substrat-run/builder': patch
'@substrat-run/dashboard': patch
---

Readers of a problem document take its sentence from `detail`, not from the deprecated `error` duplicate beside it: the app-client's batch refusal, the CLI's hostname and restore refusals, the builder studio's calls, and the generated browser client (which reads `detail` first, then an app's own `{ error }`). The field is still written; part 2 removes it.
