---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A card or a not-billable mark releases a team's serving hold and background pause only while it is held: a `payment-method` grant whose `expiresAt` has already passed no longer releases them until the next check.
