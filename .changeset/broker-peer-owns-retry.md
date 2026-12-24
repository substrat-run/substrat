---
'@substrat-run/control-plane-api': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
---

Where `DELIVERY_BROKER_PEER` gives a scope's queued peer calls to the delivery broker, a call the broker owns stays its own, retries included. A drain that holds nothing else for the broker (the broker's kick, and the drain object's return for what one left pending) leaves a young `peer-invoke` intent to the broker's peer receiver (`brokerPeerHold`), and runs one only when the broker's live receiver names it in its ask (`peerCall`). That is the way back from the peer receiver, and also how a call handed off before the scope was told `peer` gets delivered. The scope's own kick as it goes live holds no peer call. With the switch off, nothing changes.
