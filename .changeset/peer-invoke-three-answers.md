---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A queued peer call (`peer-invoke`) reads as one of three answers, `commandAnswer`, through `peerInvokeAnswerOf`: accepted with its request id while queued, done with the target's result, or refused with a taxonomy code. The drain journals a code for every peer refusal, and a refusal at the target's door settles at once instead of being retried.
