---
"@substrat-run/kernel": patch
"@substrat-run/control-plane": patch
---

Keep young lake events with their broker while the reserve drain ships older events from the same batch. A broker kick lifts the hold only for its own phase when intent and lake requests coalesce.
