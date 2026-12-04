---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

A fixed cadence is counted per tenant (K-69, #3540). A scope object's scope-work points for a declared schedule's work say whether the sweeper's pass ran it on its cadence or the scope's own due alarm did (`substrat.scope_work.trigger`, blob 8, stamped only where the due alarm can run), the kernel exports the rule a reader applies (`isFixedCadenceWork`), and staff read each tenant's rows per day with the cadence's share apart at `GET /meters/scope-work`, live from the scope-work dataset.
