---
'@substrat-run/adapter-cloudflare': patch
---

A scope's liveness pulse that finds the scope's newest pulse row for the same app, version and operation at least eight minutes old moves that row's time on, instead of adding a row and its five indexes. What reads the pulse reads the same row.
