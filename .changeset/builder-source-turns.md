---
"@substrat-run/builder": patch
---

Overlapping pushes of one team no longer run the builder out of memory: a build lets go of its source once the container has it, and sources are read one at a time.
