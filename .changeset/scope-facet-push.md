---
"@substrat-run/contracts": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/cli": minor
"@substrat-run/builder": patch
"@substrat-run/control-plane": patch
---

A vertical that serves its scopes through the supervisor (`substrat.entry.scopes: "supervised"`) can
now be pushed to a control plane that says it ships the scope facet: `substrat push` carries the
facet as a Text module, and the upload binds the Worker Loader that loads it. No control plane says
so yet, so such a push is still refused everywhere, as before.
