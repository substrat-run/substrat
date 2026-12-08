---
'@substrat-run/kernel': patch
---

An install's release notice no longer calls a move back to an older release an update. When `prod` rolls back under a serving script, `installReleaseNoticeOf` names no `update`, where it used to say the older version had been applied.
