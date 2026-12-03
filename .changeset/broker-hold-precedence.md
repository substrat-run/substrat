---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

Keep young broker-live intents with the broker even when the scope wake has yet to ask for a drain. The scope-wake backstop still applies outside the broker window, and both holds yield before the pending queue fills.
