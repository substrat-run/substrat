---
'@substrat-run/kernel': minor
'@substrat-run/control-plane': patch
---

A scope with more domain events than one scheduled pass ships no longer falls behind: the pass hands the rest to that scope's drain object, which ships batch after batch until it has caught up, and the pass's log line says how far behind a scope is. Kernel: `PlatformSweepOptions.eventDrainBacklog`, and `backlogRunning` and `behindSince` on the event-drain report.
