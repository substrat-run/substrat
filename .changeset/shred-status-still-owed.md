---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
---

An erasure's status answers `done` only when no fork of the scope and no dependent app is still owed the erasure; otherwise `done-here`, naming them. The receipt it answers names the dependents. With no receipt in the record but the person's key recorded as destroyed, it answers `erased`, with the receipt marked lost.
