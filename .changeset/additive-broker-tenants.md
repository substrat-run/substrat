---
"@substrat-run/control-plane": patch
---

Add `DELIVERY_BROKER_LIVE_TENANTS`, an independent broker-live allowlist for explicit tenant IDs. It defaults to off, leaves existing live selectors in effect and rejects a fleet-wide value.
