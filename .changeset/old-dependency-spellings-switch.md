---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

D-89, Q5: a push that still writes `substrat.calls`, `substrat.people` or an import naming its sender is warned with the exact `dependencies` that replaces it, on both push routes. `refuseOldSpellings` refuses such a push instead; it is off by default, and no stored version stops. `GET /old-spellings` (staff, bounded) lists which running versions still write one, reading calls, people, imports by sender and delegations by app, and saying what it cannot read. `oldSpellingsOf` and `replacementDependenciesOf` in contracts are the one reading.
