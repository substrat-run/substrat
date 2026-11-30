---
'@substrat-run/engine-absence': minor
'@substrat-run/demo-meridian': minor
---

`absence/expire-stale` is due by an event (#3540): a request makes the expiry due on the day after its start, and each run makes it due again for the earliest pending request, so a scope with no pending request has nothing to wake for. The daily cadence still runs it on a host that does not run due work from the scope's alarm, so the peer floor is unchanged.
