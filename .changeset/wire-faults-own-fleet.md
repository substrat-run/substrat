---
'@substrat-run/control-plane-api': patch
---

The wire faults report counts only the scripts of the environment's own fleet; lines of any other service, or naming none, are counted apart as `notThisFleet`, and a fleet that cannot be listed leaves the faults unread.

The fleet-wide cutover counts, and the hold that no signed call was accepted, read the same scripts only; a fleet that cannot be listed leaves the counts unread, which hold the flip.

The readiness response's `counts.tally` now counts this fleet's scripts only, where it counted every service in the account's log.

The fleet is listed within a bound on the directory calls, the time and the scripts it spends; a fleet larger than one request lists leaves what is judged on it unread, with a reason of its own, and the flip stays held.
