---
'@substrat-run/adapter-cloudflare': patch
---

A schedule run's record of when it ran leaves the scope's write revision alone when nothing at all was written in the scope since the run was claimed and its status is the one already recorded: one row less written on every idle run of every schedule.
