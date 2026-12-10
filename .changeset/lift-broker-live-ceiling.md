---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": patch
"@substrat-run/contracts": patch
---

A broker-live scope whose intent caps are lifted (B18, K-74) refuses at nothing: the 256-row and 4 MiB ceiling, and the reserve a routed connector delivery left for the module's own intents, are removed now that the drain reads pending intents in pages (#4183). Removed from the kernel: `MAX_PENDING_BROKER_LIVE_REQUESTS`, `MAX_PENDING_BROKER_LIVE_BYTES`, `BROKER_LIVE_MODULE_RESERVE_ROWS`, `BROKER_LIVE_MODULE_RESERVE_BYTES`, `PENDING_INTENT_LOAD_SQL`, `pendingIntentLoadOf`, `PendingIntentLoad`, `brokerLiveRoomRefusal`, `brokerLiveRoutedRoomRefusal` and `assertBrokerLiveRoom`. Every other scope refuses as before.
