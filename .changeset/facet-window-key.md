---
'@substrat-run/kernel': patch
---

The event explorer's window (`facetEvents` with `since`) bounds the outbox key from its start as well as the time, so a type's window seeks `(type, id)` instead of walking every event of the type. Its end bounds the time alone, so an event whose id ran ahead of its time is still counted.
