---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

K-70: the down channel a fleet walk admitted has a record of its own (`_substrat_wire_down_channel`), written with the walk's admin row and caught up from the newest applied one on every start and restore, so the wire's signed-only admission no longer reads the admin log and survives its window. `HostAdmin.wireDownChannel` reads it.
