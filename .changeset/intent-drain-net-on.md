---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
---

`INTENT_DRAIN_NET=on:<apps>` is accepted (`intentDrainNetOn`): the named apps' scopes note as under `compare`, and the scheduled pass asks a scope for its intents only when the tenant due index lists it as overdue, through `runPlatformSweep`'s new `platformRequestsLeftToNet` filter, which counts the rest in `platformRequestNetLeft`. A scope left to the net stays a candidate of the storage gauge (`leftToNet` on its report). The comparison gives each missed scope its reason (`missedWhy`, `walkedWakeOf`) and returns them (`missed`). Unset, `off` and `compare` walk as before.
