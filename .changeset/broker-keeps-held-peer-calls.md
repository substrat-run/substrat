---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
'@substrat-run/contract-tests': minor
---

Where the delivery broker carries a scope's queued peer calls, a call held by its team's pause or its tenant's hold now waits at the broker, without spending an attempt, until the pause ends, and a queued call whose stored row cannot be read is refused by the broker's delivery as the drain refuses it. The control plane's answer to the broker can say when a pause ends.
