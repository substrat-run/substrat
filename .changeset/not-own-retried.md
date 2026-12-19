---
'@substrat-run/kernel': patch
'@substrat-run/contract-tests': patch
---

The scope-level membership executor retries an accepted invite or a removal when the scope answers that its roles are not its own, instead of refusing it for good. The two disagree only while a switch between the levels rolls out.
