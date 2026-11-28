---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

The delivery broker's retries become policy (K-74, A4): a delivery per (message, receiver), each subscription's attempts and growing backoff with jitter, a pause per receiver that probes once and resumes on success, `429` and `Retry-After` as slow-down, ordering per (receiver, key), and a dead letter kept 14 days that can be resent or discarded.
`BrokerStore` takes `subscriptions` and `timing` (over `BROKER_TIMING`) in place of `delivers` and `retryMs`, and its tables are ordered, append-only steps (`broker_schema`). A receiver throws `DeliveryFailure` to say how a delivery failed.
`InProcessDeliveryBroker` and `defineDeliveryBrokerDO` take `subscriptions`, `policy` and `timing`, and expose `deadLetters`, `resend` and `discard`.
`deliveryPolicyContractSuite`, run by both adapters.
