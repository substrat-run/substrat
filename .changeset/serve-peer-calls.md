---
'@substrat-run/cli': minor
---

`substrat serve --peer <dir>[=<port>]` serves another app beside yours and carries peer calls between them as the platform does: the caller is named by `serve`, held to its declared `substrat.calls` and the chain depth, and the target's own door decides what runs. Each entry now runs in-process through the project's wrangler (`unstable_startWorker`), so every fetch the worker makes passes `serve`'s local egress.
