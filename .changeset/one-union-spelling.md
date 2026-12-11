---
"@substrat-run/contracts": patch
"@substrat-run/model-view": patch
"@substrat-run/cli": patch
"@substrat-run/builder": patch
---

`model.json`, `openapi.json` and `asyncapi.json` write a nullable field one way whatever zod your lockfile resolves, and a release whose files carry the other spelling is no longer refused or counted as a breaking change. The first push of a new `npm create substrat` project works again.
