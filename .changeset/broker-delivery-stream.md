---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
---

The delivery broker records its own delivery events (retries, slow-downs, dead letters and what became of them, a receiver's pause) for a lake stream of their own, in the transaction that decides each, when the store is opened with `deliveryEvents` (#3472).
The broker Durable Object records and ships them from its alarm only when the app's script binds `SUBSTRAT_BROKER_DELIVERY_LAKE`; nothing binds it yet (#3472).
