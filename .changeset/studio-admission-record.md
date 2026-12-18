---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

K-70: a scope's studio admission keeps its own record (`scope_studio_admissions`), caught up from each admission row in the unit that writes it, on every start and after a restore, and gone when the scope is reaped or its row deleted. A reap reads it (`HostAdmin.studioAdmission`) to know whether the scope's studio workspace goes with it, so a scope admitted before the admin log's window is reaped with its workspace.
