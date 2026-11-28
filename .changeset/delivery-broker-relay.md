---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': patch
---

Broker to broker and request-reply (K-74, A3): a delivery broker given a `relay` hands each event it holds to every subscribing app's broker through the router, once per app, and takes theirs; each hop drops a repeat by message id. An event crosses only as the producer's own export read releases it (`exportOneVia`), and an app with no broker yet is a settled hop, not a retry.
A request records who waits for it and until when; its reply is paired once and handed to a resume target, and a reply at or after the deadline is refused and logged. `BrokerRelay`, `RELAY_SUBSCRIPTION`, `BROKER_WAIT_MAX_MS`; the relay's tables are step 4 of `BROKER_SCHEMA`, and a subject's erasure in the broker reaches the requests, replies and failure texts it keeps there, and screens what arrives after.
Contracts: `relayMessage`, `relayHandoff`, `relayEnvelope` (K-66's caller lines), `relayAnswer` and `BROKER_RELAY_PATH`, which the router may sign.
`InProcessDeliveryBroker` and `defineDeliveryBrokerDO` take `relay` and expose `acceptRelayed`, `request`, `reply`, `waitOf` and `relayHops`. vertical-host's `/internal/broker-relay` door takes a `deliveryBroker` dep, and answers 404 without one.
`brokerRelayContractSuite` and `createRelayTestNetwork`, run by both adapters. The platform entry is re-emitted for the new router-signed path.
