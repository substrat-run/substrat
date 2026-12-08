---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane-api': minor
---

`substrat.dependencies`: one declaration per app an app depends on (`{ app, people? }`) or capability it needs (`{ capability }`), which push folds into `calls`, `people` and `requires` and records on the deploy manifest.
