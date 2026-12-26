---
'@substrat-run/control-plane-api': patch
---

A rollback out of a facet of a scope no facet serves now answers `409` with `reason` (`not-moved` or `move-registered`, a move that has not finished) instead of relaying the deployment's `412`, and writes no admin-log row.
