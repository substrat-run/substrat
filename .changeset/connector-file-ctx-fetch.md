---
'@substrat-run/boundary-lint': patch
'@substrat-run/cli': patch
---

`boundary-lint` and `substrat push` let an app's own connector file (`substrat.connectors`) call the `fetch` its context hands it; the global `fetch` there, and any `fetch` in module code, are still refused
