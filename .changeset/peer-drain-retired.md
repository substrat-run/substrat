---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

contracts: a stored version can record that its delivery broker sees a queued call to another app to its end by itself (`platformBrokerPeerFinish`, read from `PLATFORM_BROKER_PEER_FINISH_MARK`).
control-plane-api: a push records it (`platformBrokerPeerFinishDecision`), and a drain can be told to leave every such call to the broker, whatever its age (`brokerPeerHold.retired`). It still runs one the broker hands back, and reports how many old ones it left and which (`peerOverdue`, `peerOverdueIds`).
adapter-cloudflare: `brokerFinishesPeerCalls` reads it for the version a scope runs.
control-plane-api, adapter-cloudflare: a drain says which of the calls its caller follows by name have settled (`peerNames`, `peerNamesSettled`), and a kick coalescer's pass can take names out of its stored return (`drop`).
