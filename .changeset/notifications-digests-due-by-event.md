---
'@substrat-run/engine-notifications': minor
'@substrat-run/demo-handlebar': minor
---

`notifications/send-digests` is due by an event (#3540): holding a message for a digest makes the schedule due when that message is a day old, and each run makes it due again for the earliest person it left, so a scope holding nothing for a digest has nothing to wake for. The 15-minute cadence still runs it on a host that does not run due work from the scope's alarm, so the peer floor is unchanged.
