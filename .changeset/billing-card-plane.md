---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

Add a card in Billing (D-88): an owner or admin opens Stripe's page that saves a card for the team, and the portal where it is replaced or removed, through the platform billing app's own Stripe connection. On the way back the card is read from Stripe at once. Behind `BILLING_CARD=on` with `BILLING_APP`, off by default. Nothing is charged yet.
