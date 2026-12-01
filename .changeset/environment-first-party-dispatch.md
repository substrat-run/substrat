---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A named environment given connections of its own (D-83, #3530 step 6) now has WooCommerce's write-back sent through its own store connection: `connectorDispatchHandler` takes an `ownConnector`, the dispatch held to the drained scope's own connection, and `keyedDispatch` takes `{ own: true }`, which refuses a request naming the tenant's connection. A first-party provider without one stays inert in every environment, and a dispatch handler handed such an event regardless refuses it (`ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL`) rather than using the tenant's connection. An install's dispatch does not change.
