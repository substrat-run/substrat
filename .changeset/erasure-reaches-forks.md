---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

A subject erasure reaches the copies forked from its scope: every scope of the tenant whose `forkedFrom` chain reaches it (`forksReaching`, through a copy deleted between, read from the admin log; archived ones count) is held as owed before the erased scope's own hold, tried once, and finished by the owed-erasure pass. The forks are searched again once the scope's redaction lands, before its row settles, and again when the pass lands an erasure that was owed, so a fork made in between is held too. The receipt gains `forks` (an outcome each) and `forkNotes` (what was not searched, `FORK_NOT_SEARCHED_NOTE`, and each fork still owed, `forkNotesOf`), kept in their own `eraseAtForks` admin row (`recordForkErasures`) and answered as they stand now by the status read; an owed answer (`202`) carries them too.
