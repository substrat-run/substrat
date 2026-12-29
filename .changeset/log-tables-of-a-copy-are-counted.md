---
'@substrat-run/contracts': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

A copy's log tables are counted against what the table still holds: a directory copy that carries fewer rows is refused, and a stored one says how many left while it was read (`left`).
