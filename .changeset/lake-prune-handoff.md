---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
---

contracts: `PLATFORM_LAKE_PRUNE_HANDOFF_MARK` and the stored manifest's `platformLakePruneHandOff`, which a push records for a bundle that can take its outbox prune from the pass.
kernel: `outboxPruneHandOffAnswer`, `lateDays` and `lapDays` on the alarm prune's answer, and the sweep hands `eventDrainDelegate` the prune's own `due`, judged once.
adapter-cloudflare: a scope takes its outbox prune from the pass (`takeOutboxPruneHandOff`) in its own prune hour, for the version the pass saw and with the pass's subscribers, under a lease its own clock caps; its alarm then deletes, re-checking all of it in the delete's transaction, and a plain prune takes the job back in its own. A facet, a copy carried to another script, a scope that is not active and one that has just loaded take none.
control-plane-api: `LAKE_PASS_NET=on:<apps>`, honoured beside `LAKE_PASS_NET_COMPARED_SINCE` a week back, and `VerticalClient.takeOutboxPruneHandOff`.
vertical-host: `/internal/prune-drained` hands the prune to the scope when the pass asks (`handOff`).
kernel, adapter-cloudflare, control-plane-api, vertical-host: the hand-over carries the pass's retention (`retentionDays`; a scope handed none deletes nothing), and what the alarm deleted is written beside the delete and answered by the scope's next visit (`alarmPruned`: how many, up to when, at when), which the host records as its own `pruneEvents` admin row. A scope whose alarm never held a hand-over reads and writes nothing more than before.
