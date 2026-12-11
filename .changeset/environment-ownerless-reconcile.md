---
'@substrat-run/vertical-host': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

Storing a connection of its own on a named environment now reaches the environment's scope. An app that keeps an owner record has none for an environment, so the delivery was refused and the scope kept sealing to production's key. An install without an owner record is refused as before. Update the app's packages and push the environment again to receive it.
