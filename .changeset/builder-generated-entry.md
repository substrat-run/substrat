---
'@substrat-run/builder': minor
'@substrat-run/builder-workspace': minor
---

A build runs on a generated worker entry: the host declares `substrat.entry` once the model and provision module exist, re-emits `src/worker.generated.ts` with `substrat entry` after every turn, and the new `entry` gate checks it.
