---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': minor
---

The platform's delivery broker relays over the relay's hosted transport where the uploader binds it (`SUBSTRAT_BROKER_RELAY`), through `supervisorRelayRouter`, with its scope ends on the app's own host; unbound, it relays nothing, as before. A relay router's `subscribers` is now told the sending scope.
