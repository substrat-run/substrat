---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

D-90: a queued peer call can be delivered by the delivery broker instead of the platform's drain, behind a delivery mode with `peer` that no hosted scope is told yet. `peerIntentReceiver` and `PEER_RECEIVER` in the kernel, a `peer` subscription on both brokers, `brokerPeerContractSuite`, and `brokerPeerDelivery` / `runIntentStep` in the control-plane API. The drain stays the default path.
