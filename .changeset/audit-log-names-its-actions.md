---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
---

A read of the admin log by action writes the platform's own action names into its statement instead of binding them as a list, so the list itself is no longer read on every call. Each read keeps the index it used.
