---
'@substrat-run/control-plane-api': patch
---

The wire cutover counts read every `wire` line again: grouped only by fields every line carries, with refusal reasons read in a second query, so an accepted line (no reason, no fault) is no longer dropped and the `signed-only` gate can see signed calls.
