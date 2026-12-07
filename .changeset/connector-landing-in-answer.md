---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/connector-stripe': minor
'@substrat-run/control-plane': patch
---

A connector's `reconcile` may answer what it lands instead of being handed a door into its scope (#3377): contracts adds `land` and `holds` to an ok call answer, `withCarriedState` checks the held rows live, lands each in the call's one scope as the connection, then applies the writes, Stripe's sweep answers that way (`stripeReturnCalls(…, { carried: true, answered: true })`), and the control plane takes that path for a provider in both `CONNECTOR_STATE_IN_CALL` and `CONNECTOR_LANDING_IN_ANSWER`, unset everywhere.
