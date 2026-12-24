---
'@substrat-run/connector-planima': patch
---

A plan that takes several passes to land finishes even when it is edited meanwhile: the sync that started lands its facilities as they are, under an id of that landing's own, and the next sync picks up later changes. A `syncId` never stands for two contents.
