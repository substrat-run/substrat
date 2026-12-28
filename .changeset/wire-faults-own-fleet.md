---
'@substrat-run/control-plane-api': patch
---

The wire faults report counts only the scripts of the environment's own fleet; lines of any other service, or naming none, are counted apart as `notThisFleet`, and a fleet that cannot be listed leaves the faults unread.

The fleet-wide cutover counts, and the hold that no signed call was accepted, read the same scripts only; a fleet that cannot be listed leaves the counts unread, which hold the flip.

The fleet is listed for at most a bounded number of scripts; a larger one leaves what is judged on it unread.
