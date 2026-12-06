---
'@substrat-run/control-plane': patch
---

Production and TEST upload every vertical with `SUBSTRAT_PURGE_DUE=event` (`VERTICAL_PURGE_DUE`, #3540): a scope with a sweeper runs its purges, its `due: 'event'` schedules and, where it has such a schedule, its job runs from its own alarm, with the sweeper's pass as the net. The schedules and job runs move to the alarm only after the sweeper's first pass over the scope, which for a new scope can be up to one sweeper interval away. It reaches each script at its next upload or serve.
