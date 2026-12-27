---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': minor
---

A whole-directory restore keeps every subject key and admin-archive key the directory holds as shredded, including one shredded after the copy was taken, and every subject erasure it holds as owed, at a scope or at a dependent app, as it holds it (on the pure host also the erasures a load left a scope owing). No scope's erasure epoch falls: each is raised one past both the copy's and the directory's, so no copy taken before the restore counts as taken after an erasure it may predate. New kernel exports: `reapplyKeyTombstones`, `HELD_SUBJECT_KEY_TOMBSTONES_SQL`, `HELD_ADMIN_ARCHIVE_KEY_TOMBSTONES_SQL`, `HELD_OWED_ERASURES_SQL`, `HELD_DEPENDENT_ERASURES_SQL` and `HELD_SCOPE_EPOCHS_SQL`.
