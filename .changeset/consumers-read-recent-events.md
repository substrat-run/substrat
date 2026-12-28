---
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/adapter-sqlite": patch
---

A call no longer reads every kept event to find what its module consumers are owed: it reads the recent ones, all of them once a day, and none after a call that wrote nothing.
