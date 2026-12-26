---
"@substrat-run/adapter-cloudflare": patch
---

A stage a scope class rollback left behind with no progress record naming it (its run stopped between staging the first page and recording it) is replaced by the next rollback under a later claim, instead of refusing every rollback until the stage ages out. A stage the live claim, a copy job or a load in progress holds is never replaced.
