---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/connector-stripe': minor
'@substrat-run/control-plane': patch
---

A connector call can answer a compare-and-swap write of its connection's state, the third hop role of D-73 (#3377). Contracts' `connectorCallStateSwaps` is an optional `swaps` on an answer: each writes its value only while the row still holds what the call was carried, and one that lost is dropped. `withCarriedState` applies them for a call that holds no lease, over the rows it carried and only those, and refuses a swap under a lease, beside a plain write or on a projected read. Stripe's sweep reconcile serves the rows its call carries (`stripeCallState`: its checkout row and its scope's binding) and answers its write of the row as a swap; a checkout Stripe no longer has is marked missing by the pass. `firstPartyPassReturnDoor` takes a connector's `carriedState`, and the control plane carries Stripe's rows behind `CONNECTOR_STATE_IN_CALL=stripe`, which no environment sets. Off, the ledger is handed live, as before.
