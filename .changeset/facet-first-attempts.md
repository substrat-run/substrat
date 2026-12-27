---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

A scope facet's executor retries, first attempts and freshness checks run from its supervisor's alarm, as the object form's run from its own: the supervisor forwards `SUBSTRAT_EXECUTOR_FIRST_DUE`, and the facet's alarm asks the sweeper to run that work and is told which it took. The platform entry is re-emitted for the sweeper's new argument.
