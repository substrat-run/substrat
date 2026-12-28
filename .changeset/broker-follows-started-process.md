---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
---

Where the delivery broker carries a scope's queued peer calls, a call that starts a process in the other app is followed by the broker until the process ends, rather than by the drain. A receiver can now keep a message and ask for it again later (`DeliveryFailure`'s `waitMs`) without spending an attempt or slowing its other deliveries, and the control plane's answer to the broker can say that a started process is still running.
