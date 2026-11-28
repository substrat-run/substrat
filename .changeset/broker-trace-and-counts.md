---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/dashboard': patch
---

The delivery broker records the trace a message was committed under and counts exactly what it does (#3474). Each message keeps the invocation that wrote it, plus the W3C trace id of the request whose commit handed it off. A backlog row from an earlier commit is never stamped with a later trace. Receipt, delivery, retry and dead-letter points now carry that trace, and the dead-letter view shows it. The broker also keeps exact per-day counts: received, delivered, retried, dead, resent, discarded and expired, per scope, channel and receiver. Each count is written in the same transaction as the decision it counts. With a `SUBSTRAT_BROKER_LAKE` Pipelines binding, the broker ships the counts to the lake at most every five minutes from its alarm. A day is kept for 62 days once shipped, and for 400 days at most. `counts()` reads them, and `BrokerLakeSink` is the seam. Nothing binds the stream yet. This adds broker schema step 5: two message columns and a counts table.
