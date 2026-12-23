---
"@substrat-run/vertical-auth": minor
"@substrat-run/dashboard": patch
---

An app that mounts its own sign-in can take back-channel logout: `receiveBackchannelLogout`, `sessionHasEnded` and the `EndedSessionsDO` store. A logout that could not be recorded is answered 503. The dashboard uses them, so a session ended at its issuer ends there too.
