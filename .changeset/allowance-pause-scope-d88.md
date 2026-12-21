---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-cloudflare": minor
---

D-88's hard cap reaches a hosted app's own scopes: the tenant's background pause rides the lifecycle delivered to each scope (`ScopeLifecycle.pausedUntil`, a change of the pause moving the tenant's revision so the heal sweep delivers it). While it lasts, a CP-less scope runs no background work (its retries, jobs and container passes, its schedules, its freshness checks and its sweeper's pass are held as a suspended scope's are, and left due) and refuses a caller's writes (`ctx.sql` writes and the effecting verbs, `forbidden` with reason `payment_required`) while answering its reads. The lapse is judged by the scope's own clock. Nothing is deleted, and a deployment from before the field runs as it did.
