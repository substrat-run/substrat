---
'@substrat-run/kernel': patch
---

The event explorer's window (`facetEvents` with `since`/`until`) bounds the outbox key as well as the time, so a type's window seeks `(type, id)` instead of walking every event of the type.
