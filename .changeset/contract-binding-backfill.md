---
"@substrat-run/control-plane-api": minor
---

Staff can backfill the contract bindings of installs made before an install bound its contracts (`POST /contract-bindings/backfill`, one page of one app's installs per call, a dry run unless told otherwise). It records the contracts on the row an install already holds, binds where one install of the tenant fits, and names every other install with the choice its tenant has to make.
