---
'@substrat-run/cli': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

An app whose worker entry is written by hand can ship both scope forms with `substrat.handWrittenEntry: { "scopes": "new-supervised" }`. `substrat push` and `substrat serve` refuse it unless the entry and the built worker carry both, and `supervisedScopesFrom(env)` gives a host the second class. An app that does not declare it pushes what it did.
