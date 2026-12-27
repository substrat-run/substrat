---
'@substrat-run/cli': patch
---

`substrat push` always asks for an accepted build and follows it; `SUBSTRAT_ASYNC_BUILD=0` no longer holds the request open, and `--async-build` is accepted and does nothing.
