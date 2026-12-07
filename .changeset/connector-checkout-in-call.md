---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/connector-stripe': minor
'@substrat-run/control-plane': patch
---

A checkout opened inside a vertical's request is a role of the connector call contract (`checkout`, #3377): contracts adds it to the first-party call, `firstPartyCheckout` makes the call over the opened connection with the live ledger and the scope's door beside it, Stripe serves it (`stripeCheckoutCalls`), and the control plane takes that path for a provider in `CONNECTOR_CHECKOUT_CALL`, unset everywhere.
