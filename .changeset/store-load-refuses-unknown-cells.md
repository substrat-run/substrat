---
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/contract-tests": patch
---

A restore is refused before anything is written when one of the dump's scope stores holds a value no database column can, naming the store, the table and the column, as it already is for the scope's own tables.
