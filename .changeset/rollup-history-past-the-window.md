---
"@substrat-run/control-plane-api": minor
---

Request, cost and meter days older than the directory's window are read from the lake, once `DIRECTORY_LAKE_READS` is on for them. A platform-wide read that comes back short of what the directory recorded is refused.
