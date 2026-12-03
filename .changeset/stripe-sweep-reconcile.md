---
'@substrat-run/control-plane-api': minor
'@substrat-run/connector-stripe': minor
'@substrat-run/control-plane': patch
---

control-plane-api: `firstPartyPassReturnDoor` opens a connection once for a pass and makes one contract `reconcile` call per record over it. connector-stripe: the sweep re-reads each outstanding checkout as one `reconcile` call for the scope its row names (`runStripeCall` serves it with the ledger and that scope's door handed beside it, `stripeReturnCalls`, `stripeSweepPass`); an unpinned key's account is still asked at most once a pass. control-plane: Stripe's sweep is made over the contract (#3377).
