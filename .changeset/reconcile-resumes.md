---
'@substrat-run/kernel': patch
'@substrat-run/control-plane': patch
---

A store connection's delete check goes on where the last pass stopped, its position is saved along the way, and a sweep row says when the pass's time or size limit ran out instead of "did not land".
