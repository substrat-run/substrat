---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A team's card on file (D-88): the platform's billing app tells the control plane whether a team has a card through a new `set-payment-standing` request, and the control plane grants or revokes the team's `payment-method` entitlement. Only the app named by `BILLING_APP`, in its own tenant, is admitted; unset, the request is not handled.
