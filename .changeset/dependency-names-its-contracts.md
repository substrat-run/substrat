---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
---

An entry in `substrat.dependencies` may name the contracts the app uses with that app, for example `{ "app": "todo", "uses": ["@todo/lists@1"] }`. A push is refused when the app's model does not use a contract it names. Naming one gives no access.
