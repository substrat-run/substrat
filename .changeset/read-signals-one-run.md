---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
---

A pass of read signals runs a derived `get` or `list` once for everyone watching it with the same input, and each person's declared check alone, where no guard is declared (#4361 row 7). The kernel exports `sharedReadChecksOf`.
