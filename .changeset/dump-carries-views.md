---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

A dump carries the scope's views, filed under its first module table, and says which kinds of object it looked for (`objectKinds`). A load drops every view before the tables and makes the dump's views again after everything else, refusing one that does not read. A dump that does not say it looked for views is refused when the app's migrations its journal names make a view, unless a person passes `acceptSchemaLoss`. A move into a facet carries views.
