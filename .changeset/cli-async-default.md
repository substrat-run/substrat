---
'@substrat-run/cli': minor
---

`substrat push` and `substrat preview create` no longer hold their request open while the platform builds: the platform accepts the build, and the push follows it to its version. A push that stops early loses nothing, since `substrat push --follow` picks the build up again. `SUBSTRAT_ASYNC_BUILD=0` waits as before.
