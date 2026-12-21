---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
---

K-70: the admin log is pruned only row by row, each row's sealed archive read back from the lake, opened and matched against the directory's own row first; the census proves the admin log the same way.
