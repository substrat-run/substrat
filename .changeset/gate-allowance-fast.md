---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

The D-88 change gate reads a team's month in a fixed number of rounds however many tenants the team manages, and keeps it for 60 seconds per team (`billingGateCache`, `gateAllowanceCache`); the card is still read on every change.
