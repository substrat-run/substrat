---
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': patch
'@substrat-run/control-plane': patch
---

`environment rm --delete-data` now also deletes the script the environment served from, once its preview is reaped, and only past one guard: an environment script's own name, no scope or copy still on it, and nothing stranded. A script the guard keeps is named with the reason (`scriptKept`).
