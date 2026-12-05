---
'@substrat-run/adapter-sqlite': minor
'@substrat-run/kernel': minor
---

`InProcessDeliveryBroker`'s `relay.edges` applies a subscribing app's declared receiver policy (K-74): each (app, type) is its own subscription under that app's attempts, backoff and order, and the relay carries only the apps no edge covers.
The kernel exports `screenRelayError`, the relay's screen of a failure's text against erasure tombstones, which those edges reuse.
