---
'@substrat-run/connector-stripe': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Stripe runs over the one connector call contract: its probes are calls the control plane makes in its own process (`runStripeCall`), opened by the account the connection is keyed on, and every Stripe function is handed one connection instead of a `ScopeHost`. `createStripeCheckout` takes the chosen connection's door, `handleStripeCallback` and `sweepStripe` a door held to one connection id, `bindStripeScope` a binding door, `listStripeBindings`, `unbindStripeScope` and `stripeConnectionActivity` the connection's state, `probeStripeConnection` an opened credential and `stripeCredentialSummary` the credential itself. Checkouts, references and the webhook keep their keys and shape, and a payment is opened, heard, swept and landed as before. `@substrat-run/control-plane-api`'s connection state gains `swap` (`FirstPartyConnectionState`), and `firstPartyConnectionDoor`'s opener takes the account a keyed connection is opened by.
