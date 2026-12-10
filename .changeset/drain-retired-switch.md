---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

The drain can be retired per live tenant or app (K-74, G). `DELIVERY_DRAIN_RETIRED`, off by default, leaves every pending intent of a live scope it names to the broker, from any kick but the broker's own. Each pass writes a `delivery-drain-retired` line counting what the drain would have run. The drain engine takes `brokerOverdueBefore` and reports `brokerOverdue`.
