---
"@substrat-run/contracts": patch
---

The built package holds one instance of each schema expression it repeats, so a worker that loads it starts with less memory. An app that calls `.register()` on a field of a contracts schema would now mark an instance other schemas share, so it should register a schema of its own instead.
