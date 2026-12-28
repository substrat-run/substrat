---
'@substrat-run/control-plane-api': patch
---

The wire faults report counts only the scripts of the environment's own fleet; lines of any other service, or naming none, are counted apart as `notThisFleet`, and a fleet that cannot be listed leaves the faults unread.
