---
"@substrat-run/cli": minor
"@substrat-run/builder": patch
"@substrat-run/docs": patch
---

The platform build holds a declared worker entry to its declarations (D-76, #3525): beside the surface check it re-emits `substrat.entry` with the `@substrat-run/model-emit` the project pins and refuses a release whose committed entry is missing, stale or cannot be rendered, naming the file, its first differing line and `substrat entry`. A project that declares no `substrat.entry` keeps its hand-written entry and is not judged. `entryVerdict` is the check, exported from the CLI.
