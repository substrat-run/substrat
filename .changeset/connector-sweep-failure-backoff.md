---
'@substrat-run/kernel': patch
---

A connection whose sweeps achieve nothing is retried once, then waited out in growing steps up to six hours; a success, a changed release or binding, or a re-stored credential ends the wait.
