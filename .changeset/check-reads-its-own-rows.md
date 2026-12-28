---
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/adapter-sqlite": patch
---

A permission check no longer reads every record shared with the person asking: it looks up their roles and the one grant that decides.
