---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A team's month past its allowance is charged once, whichever Stripe connection the billing app is on: the overage run reads what the app's other Stripe connections recorded for the month before charging through the current one.
