---
"@substrat-run/control-plane-api": minor
---

A push whose version imports another app's event by naming that app (`consumes[].from`) is answered with a warning naming each import and the contract use that replaces it (`events.uses`, D-89). The push still publishes; the old spelling keeps working until a release announced at least 90 days ahead refuses it.
