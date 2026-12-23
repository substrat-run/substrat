---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A seeded preview whose sample world's build does not finish is discarded rather than left reading as built: the door answers `WORLD_BUILD_FAILED`, also for a build asked over people already seated, and the control plane suspends the preview so the next push starts from an empty one.
