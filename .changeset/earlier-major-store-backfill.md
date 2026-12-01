---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A release into an earlier major of a listed app now runs the promote's store backfill against that major (K-65, #3539). It reads the declaration of the version that major's script runs, mints a newly declared tenant store or bucket for the tenants installed on that script, attaches the bindings there, and reports it in the promote answer's `storeBackfill`. An install on another major is not minted a store its version does not declare. A scope's `/health` and its re-provision now judge an install by the major its script serves, so `substrat scope provision` mints a store that major declares, attaches it to that major's script and hands its handle to the reconcile. A promote on the newest major is unchanged.
