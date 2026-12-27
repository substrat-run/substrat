---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
---

`INTENT_DRAIN_NET=on:<apps>` is accepted for exact app IDs (`intentDrainNetOn`; `on:all` is refused): the named apps' scopes note as under `compare`, and the scheduled pass asks a scope for its intents only when the tenant due index lists it as overdue, through `runPlatformSweep`'s new `platformRequestsLeftToNet` filter, which counts the rest in `platformRequestNetLeft`. A scope the filter would leave that is due for the storage gauge is drained as before, the daily canary (`platformRequestNetCanary`), reusing the gauge's one attempts read; without a gauge or that read the filter is not applied (`platformRequestNetFellBack`). A left scope is drained once after its schedules enqueue requests (`platformRequestNetDrainedAfterSchedules`). A scope holding an unsettleable intent is noted as due since ever (`SCOPE_DUE_UNSETTLEABLE_AT`). The comparison gives each missed scope its reason (`missedWhy`, `walkedWakeOf`) and returns them (`missed`); `scopeDueLate` sees a miss from the scope's side. Unset, `off` and `compare` walk as before.
