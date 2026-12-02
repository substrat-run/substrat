---
"@substrat-run/control-plane-api": patch
"@substrat-run/builder": patch
---

An accepted build that stopped before the builder answered (#2931), whether the builder's agent rejected or a write inside it threw, now keeps the runtime's error on a row only staff read, as a waited-for build already did. The caller still gets a 502 with a sentence that names the build's id and says neither that the build was accepted nor that it was not. Nothing marks a record for it, so a build that was stored is still started and restarted by its alarm.
