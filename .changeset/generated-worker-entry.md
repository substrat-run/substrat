---
'@substrat-run/model-emit': minor
'@substrat-run/boundary-lint': patch
---

`renderEntry` writes a vertical's worker entry from its declared operations and provision module. Boundary-lint's R10 now reads the entry `runtimeNeeds.entry` declares, such as a generated one, instead of only `src/worker.ts`.
