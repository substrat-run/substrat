---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
---

Every scope now has the storage a scope-level membership executor needs (K-82): a removal fence keyed by the position of the removal's own scope event rather than a time, and an admin log kept beside the role. The kernel exports the tables and the functions that raise and read the fence and record a row; both adapters build them. Nothing writes to them yet.
