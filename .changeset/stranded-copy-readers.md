---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
---

kernel: a copy-ledger entry may be `stranded` (`STRANDED_COPY_STATE`), and `isLiveCopyState` tells a live copy from a settled or stranded one. control-plane-api: every reader of the ledger treats a stranded entry as no live copy: it holds no script, and no reap or erasure asks it. An owed erasure at a reaped scope says when a stranded copy is left. `GET /scope-copies/stranded` lists them for staff (`StaffClient.listStrandedCopies`). Nothing writes the state yet.
