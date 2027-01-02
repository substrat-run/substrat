---
"@substrat-run/control-plane-api": patch
---

The wire readiness report also counts the up-calls a script makes on a value of its own (`upCallsOnOwnValue`), so a route still in use no longer reads as uncalled.
