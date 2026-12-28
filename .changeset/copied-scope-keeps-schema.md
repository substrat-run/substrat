---
'@substrat-run/contract-tests': minor
---

`schemaCarryContractSuite`: a copied scope keeps its tables, indexes and triggers. Each path that writes a scope other than its migrations (a restore in place, a fork from a dump, a snapshot, and any a host adds) is held to the schema the source had.
