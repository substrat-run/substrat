---
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/control-plane": patch
---

A request that stays pending under the delivery broker (a provider asking to wait, a person who has not answered) is tried again by the platform until it settles, and no longer pauses the app's other requests.
