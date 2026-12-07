---
'@substrat-run/vertical-auth': minor
'@substrat-run/vertical-host': minor
---

`door.storeCall` takes `onBehalf: 'session'` (K-67): the door obtains the signed-in person's own live token itself, with the session's kept refresh token (`refreshTokens: true`), through vertical-auth's new `sessionToken`, before anything is minted.
