---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
---

A directory start catches up its admin records over the rows written since its last start rather than over the whole admin log (`adminRecordCatchUpsAfter`).
