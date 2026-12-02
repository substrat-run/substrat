---
'@substrat-run/connector-stripe': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Stripe binds over the one connector call contract: `runStripeCall` serves the `bind` role, which admits no options and calls nothing, and `bindStripeScope`, `unbindStripeScope` and `StripeBindingDoor` are gone. `keyedInspection` gains `bind`, which refuses a missing landing key before the connection is opened, opens it by the account it is keyed on, makes the call and keeps the binding where `keyedBindings` keeps it. A Stripe binding keeps its key and shape.
