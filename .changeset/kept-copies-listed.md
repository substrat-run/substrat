---
"@substrat-run/control-plane-api": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": patch
---

Staff can list the kept copies nobody has resolved yet (`GET /scope-copies/kept`), a page at a time, and resolving one settles its ledger entry. `listScopeScriptCopies` takes `afterCopy` to read the copy ledger across scopes.
