---
'@substrat-run/connector-stripe': minor
'@substrat-run/control-plane': patch
---

A Stripe checkout served as a connector call answers a refusal as its result, with the status and words the app is shown, and any other failure as a failed call, rather than throwing either. `runStripeCall` no longer takes `rethrow`.
