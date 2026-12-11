---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/router': patch
---

An event another app receives says where it stands in its entity's own stream: `event.sequence` has its number, and the number of the last event before it that the receiver was due, so a copy of the entity can tell a loss from an event it never subscribed to. An app that offers an entity keys its events on it, so they arrive in order (K-75). `RelayRouter.subscribers` answers each app with the types it imports.
