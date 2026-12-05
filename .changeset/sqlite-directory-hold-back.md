---
'@substrat-run/adapter-sqlite': patch
---

A self-hosted directory whose connections or sweep-runs table predates a column and has no copy of that column's index opens again: the two indexes are created after the columns are added, not before.
