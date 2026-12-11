---
'@substrat-run/kernel': patch
'@substrat-run/control-plane': patch
---

The event lake receives every event. An event that no person emitted (a schedule, a connection, a capability, another app or the platform) carried its actor in a form the lake's table does not take, and was left out while its outbox row was marked as shipped.
