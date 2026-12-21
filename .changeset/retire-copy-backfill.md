---
'@substrat-run/control-plane-api': minor
---

K-70: the copy-ledger backfill is retired. `POST /scope-copies/backfill` and `backfillScopeScriptCopies` (with `BIRTH_WINDOW_MS` and `CopyBackfillPage`) are removed: it was a one-time walk, and the last decision that read the admin log as its own record. `ADMIN_LOG_RECORD_READERS` is now empty, so the admin log's window prunes when every switch says so. An environment where the backfill has not walked the whole log runs it from an earlier release before its window is set.
