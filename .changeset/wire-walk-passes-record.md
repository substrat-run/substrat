---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

K-70: the wire readiness report judges the last confirming fleet walk from the walk's own record (`wire_walk_passes`, `HostAdmin.wireWalkPasses`), which keeps every pass that is not a dry run since the newest one the judgement stops at, caught up in the unit that writes each walk row, on every start and after a restore. A confirmed walk stays confirmed however much of the admin log is kept, and a dry run no longer takes room the walk's passes need.
