---
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane': patch
---

A synchronous read a vertical makes on its worker's own request path needs no platform credential (K-58 step 6, #3374 decision (d)(2)). The control plane accepts the caller the dispatch proves instead on the connection bindings, the poll-now, the checkout, the connect-link list and reading the mail-in address. A call it cannot prove, such as one from inside a Durable Object, still presents the credential, and every write still does. `listBindings`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress({ action: 'get' })` take `platformSecret` as optional and send it only when given one.
