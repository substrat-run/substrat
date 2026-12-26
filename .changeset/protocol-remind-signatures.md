---
'@substrat-run/engine-protocol': minor
---

A vertical can ask for the parties who have not signed to be reminded: `protocol/remind-signatures` (key `protocol:request-signature`) emits `protocol.signatures-reminded` for the pending parties whose step has begun, at most once a day per instance (migration `0008-reminded-at`).
