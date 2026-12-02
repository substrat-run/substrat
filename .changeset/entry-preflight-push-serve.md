---
'@substrat-run/cli': minor
---

`substrat push` (and `push --check`) and `substrat serve` refuse a declared generated entry (`substrat.entry`) that is missing or no longer matches what the project's pinned model-emit renders, naming `substrat entry` as the fix; a project with a hand-written entry is not judged.
