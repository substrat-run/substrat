---
"@substrat-run/control-plane-api": minor
"@substrat-run/kernel": patch
"@substrat-run/control-plane": patch
---

K-70: the access log is windowed on its lake copy (owner decision 2026-12-08, #3481). `prunableDirectoryDatasets` admits it without a history-read switch (`DIRECTORY_LAKE_WINDOWED_ON_COPY`); the admin log is still never pruned on its projected copy. `DIRECTORY_LAKE_PRUNE` stays off.
