---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

K-68 (directory split), step 3c: the directory can backfill the rows it held before its dual-write was switched on into the objects they are placed in — the registry first, then each tenant — a page at a time through the dual-write's own apply path, so a backfilled row never overwrites a newer write or brings back a deleted one. It records per tenant whether it is filled, readable by staff at `GET /api/directory-split/backfill`. Off unless both `DIRECTORY_MIRROR` and `DIRECTORY_BACKFILL` are set; nothing reads the objects yet.
