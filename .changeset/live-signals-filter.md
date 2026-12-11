---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': patch
---

The scope object can say whether a watched read still holds: it notes which tables each write could change, records what each read used and marks it `full`, `partly` or `poll`, and runs a read as the person to compare it with the answer the page holds. Nothing uses it yet; the socket that will comes next (#4361).
