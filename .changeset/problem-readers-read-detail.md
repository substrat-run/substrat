---
'@substrat-run/app-client': patch
'@substrat-run/cli': patch
'@substrat-run/model-emit': patch
'@substrat-run/builder': patch
'@substrat-run/dashboard': patch
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/router': patch
'@substrat-run/adapter-email': patch
---

Readers of a problem document take its sentence from `detail`, not from the deprecated `error` duplicate beside it: the app-client's batch refusal, the CLI's hostname and restore refusals, the builder studio's calls, a peer call's refusal (vertical-host's peer client, the router, the local peer router), the platform email relay's, a vertical's refusal read by the control plane, the CLI's preview poll, and the generated browser client (which reads `detail` first, then an app's own `{ error }`). The field is still written; part 2 removes it.

A refused restore now answers one sentence, headline and cause, in `detail`.
