---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane-api': minor
---

D-89 (Q5): a push records the apps each module names in `peers` and the platform contracts as written in `substrat.offers`/`substrat.uses`, and `GET /old-spellings` reads both, listing a version pushed before the record under `unread`. The refusal switch still refuses only `calls`, `people`, imports by sender and delegations by app.
