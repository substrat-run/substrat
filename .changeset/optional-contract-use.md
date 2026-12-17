---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/model-view': minor
---

A contract use may be declared `optional` (D-89): the app runs without an install offering it, so an install is never refused for one. It binds where one is chosen, or where exactly one live install fits and binding it contradicts neither the install another use binds to of the same app, nor a row the app already holds, nor the install its people come from; otherwise it is left unbound. A plugin's use is never optional. The bump classifier ranks an added optional use, or a use made optional, as minor, and a use made required as major. The install preflight marks an optional use in the choices it answers, so an install form owes no choice for one.
