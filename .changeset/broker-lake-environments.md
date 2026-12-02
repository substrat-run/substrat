---
'@substrat-run/control-plane': patch
---

A named environment's lake can now be its own broker's, behind `DELIVERY_BROKER_LAKE_ENVIRONMENTS`, which is off by default. The environment must have connections of its own, and its tenant or app must also be live and listed in `DELIVERY_BROKER_LAKE`. A value set before this switch existed reaches production only.
