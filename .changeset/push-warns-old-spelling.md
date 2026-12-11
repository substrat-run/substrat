---
'@substrat-run/cli': minor
---

`substrat push` warns when package.json still writes `substrat.calls` or `substrat.people`, which the one dependency replaces (D-89), and prints the `substrat.dependencies` that replaces them. Both keep working.
