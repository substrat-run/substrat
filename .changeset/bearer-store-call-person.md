---
'@substrat-run/vertical-auth': minor
'@substrat-run/vertical-host': minor
---

vertical-auth: the bearer door records a presented bearer issued to the app's own client, with an expiry and no `act`, beside the subject it resolves to (`presentedPersonToken`, `OidcConfig.ownClient`), never on it (K-67, #4144).
vertical-host: with the door's `storeCalls` answering `'person'`, a bearer caller's store call naming no `onBehalf` is made with that very token, for the router to verify; any other bearer stays the app's call (K-67, #4144).
