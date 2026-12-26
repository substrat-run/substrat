---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
---

kernel: `prunableOutbox`, the outbox prune's own judgement with nothing written, and the helpers a scope's alarm prune is timed and compared by (`outboxPruneHourStart`, `outboxSubscriberDigest`, `outboxPruneAlarmAnswer`).
adapter-cloudflare: a scope judges its outbox prune from its own alarm, once a day in its hour, and deletes nothing; `pruneDrainedEventsCompared` sets that judgement beside the pass's prune over the same rows.
control-plane-api: `LAKE_PASS_NET=compare:<apps>` and its pass line, and `VerticalClient.pruneDrainedEventsCompared`.
vertical-host: `/internal/prune-drained` answers the scope's alarm prune beside its own when asked (`alarmCompare`).
