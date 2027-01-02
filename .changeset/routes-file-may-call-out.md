---
'@substrat-run/boundary-lint': minor
---

R3 treats the routes file a generated entry mounts (`substrat.entry.routes`) as host code, so it may call `fetch`. That file alone: what it imports stays module code, and so does the file itself where module code reaches it or it registers a module. An app that names no routes file is judged as before.
