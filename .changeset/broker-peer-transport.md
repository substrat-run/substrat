---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

D-90 (§5): the hosted transport for a queued peer call the broker delivers itself. The platform broker's peer receiver asks the control plane to deliver one call (`peerIntent` on the drain door, `brokerPeerAsk` / `brokerPeerAnswer` in contracts), which runs the drain's own step for it, behind the control plane's `DELIVERY_BROKER_PEER`, off by default. A call the broker delivered records `deliveryPath: 'broker'` on its receipt, and the readiness read counts it.
