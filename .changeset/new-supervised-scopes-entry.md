---
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
---

`substrat.entry.scopes: "new-supervised"` runs both scope classes in one app: the scopes it has stay one object each, and a new one starts behind the platform's supervisor. The generated entry exports the second class, and `substrat push` and `substrat serve` bind it. A push still asks the control plane first, and none ships supervised scopes yet.
