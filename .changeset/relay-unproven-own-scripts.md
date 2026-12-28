---
'@substrat-run/control-plane-api': patch
---

The wire readiness report's unproven relay calls count only the lines naming this environment's own scripts, as the wire faults and the cutover counts do; lines naming another script are counted apart in `notThisFleet`, and lines naming none stay unattributed.
