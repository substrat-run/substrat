---
"@substrat-run/engine-protocol": minor
"@substrat-run/connector-scrive": minor
---

#4703: a signature request party may carry a `signOrder` (a positive integer; equal values are one step). The engine stores it in a new nullable column (`0007-party-sign-order`) and names it on the party in `protocol.signatures-requested` only when the caller gave one; the Scrive connector sends `sign_order` for every signatory when any party has one (a party with none signs in step 1). A request that names no order is unchanged in its rows, events and the provider request.
