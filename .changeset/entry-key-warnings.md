---
'@substrat-run/boundary-lint': minor
'@substrat-run/cli': minor
---

`substrat entry`, `push` and `serve` warn about a key under `substrat.entry` that nothing reads, naming the nearest one that is read, and about connectors the app defines that its generated entry does not mount. `substrat.entry.connectors` with a `@substrat-run/vertical-host` older than 0.164.0 is refused by that number.
