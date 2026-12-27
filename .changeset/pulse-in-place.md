---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
---

A scope's liveness pulse that finds the scope's newest pulse row for the same app, version and operation at least eight minutes old, and that row also the scope's newest schedule row, moves that row's time on instead of adding a row and its five indexes. Once any later row of the scope's exists (a real run), the next pulse is a row of its own, so a reader that takes the scope's newest row by id still finds it. In the lake a moved row ships as a new version of the same id with a later time. The SQLite host keeps the same one row.
