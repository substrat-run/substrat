---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
---

A connection's health line is written on change: an OK the line already says is stamped at most once every five minutes (`CONNECTION_USE_WINDOW`), while an error, a changed error and the first OK after an error are written at once. Connector state, and the route read model's cursor, are written only when the value differs.
