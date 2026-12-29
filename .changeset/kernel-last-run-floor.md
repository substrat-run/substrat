---
'@substrat-run/kernel': patch
---

An alarm set just after a run, for a time at or before the one that run was for, is set 1 ms after it, while that time lies at most 1 s ahead of the clock (`LAST_RUN_AHEAD_MS`).
