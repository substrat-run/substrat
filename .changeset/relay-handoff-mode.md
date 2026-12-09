---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane": patch
---

A live scope can owe its events to its app's relay (K-74): `HandOffOptions.relay`, stored as `live+relay` or `live+lake+relay`, so each event is owed the relay subscription beside the recorder and the lake. The control plane tells a scope so on its wake answer (`brokerRelay`) behind `DELIVERY_BROKER_RELAY`, off by default, and only while `SUPERVISOR_RELAY_SERVICE` is set.
