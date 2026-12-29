---
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
---

`substrat.entry.connectors: true` makes the generated worker entry mount the connectors an app defines itself (the module `substrat.connectors` names) and route the events they declare. Without it the entry is unchanged.
