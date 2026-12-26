---
"@substrat-run/kernel": patch
---

A prune keeps the retry material of a delivery that has not succeeded: the outbox row of an event whose journaled delivery is still pending or dead-lettered stays, whichever executors the caller names, until about 104 days after that delivery's last attempt: the delivery broker's 14-day dead-letter retention, counted back from the prune's `drainedBefore`, which is itself 90 days behind now. After that it is pruned like any other, so an executor an app removed does not hold rows for ever.
