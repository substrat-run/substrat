---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

K-70: the directory records where the admin log's whole archive began, its own backfill walks the admin rows before that sealed per owner (`backfill` with `archive: true`, the `backfillAdminArchive` admin action), and the admin log's prune is refused (`not-archived`) until that walk has ended.
