---
'@substrat-run/kernel': patch
---

An executor's first-attempt read starts at a mark below which every event already has its journal row, about an hour back, instead of reading the last day's events on every drain and every alarm run.
