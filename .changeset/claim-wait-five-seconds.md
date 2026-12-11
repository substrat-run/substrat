---
"@substrat-run/control-plane-api": patch
---

A platform call waits up to five seconds for a scope's replay store instead of one, so a scope busy with its own work no longer fails the call.
