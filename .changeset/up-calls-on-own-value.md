---
"@substrat-run/control-plane-api": patch
---

The wire readiness report also counts the up-calls a script makes on a value of its own (`upCallsOnOwnValue`), so a route a script still calls on a value of its own no longer reads as uncalled. Calls let in on the gateway's proof are not listed.
