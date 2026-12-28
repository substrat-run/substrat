---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane-client': minor
---

A dump carries the scope's views, filed under the first module table it carries, and says which kinds of object it looked for (`objectKinds`). A load drops every view before the tables and makes the dump's views again after everything else, refusing one that does not read; with `acceptSchemaLoss` it leaves such a view out and its admin row names it. A dump in which any module table does not say it looked for views is refused when the app's migrations its journal names make a view, unless a person passes `acceptSchemaLoss`. A move into a facet carries views, and refuses a view that does not read before it copies. A captured copy refuses a view made or dropped while it reads. The signed door holds a restore's `acceptSchemaLoss` to the signed body. `substrat scope restore` from a `.sqlite` says it looked for views only when the file holds one.
