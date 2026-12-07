---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/router': patch
---

A relay between two environments' brokers (D-83, #3530; K-74). Behind a router switch that is off by default (`ENVIRONMENT_BROKER_RELAY=on`), a named environment's broker relays to the broker of its pair, the environment the same rule as its peer call resolves, dispatched as no install, and the relay envelope names the pair's environment (`relayEnvelope.target.environment`, new and optional), which vertical-host's relay door hands to that environment's broker (`deliveryBroker(env, tenant, environment)`). Production's relays are unchanged and name no environment. A scope supervisor refuses a relay naming an environment. The router's dispatch decision gains `targetEnvironment`. Off, an environment's relay is refused as before.
