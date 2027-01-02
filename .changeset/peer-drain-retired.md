---
'@substrat-run/control-plane-api': minor
---

A drain can be told to leave every queued call to another app to the delivery broker, whatever its age (`brokerPeerHold.retired`). It still runs one the broker hands back, and reports how many it left (`peerOverdue`) and how many it ran because the scope is near its pending cap (`peerCrowded`).
