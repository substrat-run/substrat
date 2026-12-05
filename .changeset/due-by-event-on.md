---
'@substrat-run/control-plane': patch
---

Production and TEST upload every vertical with `SUBSTRAT_PURGE_DUE=event` (`VERTICAL_PURGE_DUE`, #3540): a scope with a sweeper runs its purges, its `due: 'event'` schedules and, where it has such a schedule, its job runs from its own alarm, with the sweeper's pass as the net. It reaches each script at its next upload or serve.
