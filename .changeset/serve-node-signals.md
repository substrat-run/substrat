---
'@substrat-run/vertical-host': minor
---

`serveNode(app, options)` from `@substrat-run/vertical-host/node` serves an app from node and completes the signal socket's upgrade on `GET /api/reads`; `readSignalsOn(process.env)` reads `SUBSTRAT_READ_SIGNALS`. Off by default; one process only.
