---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

adapter-cloudflare: behind `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` (off by default, bound by nothing yet), a scope's own alarm makes the executor first attempts an operation's tail missed, a grace after their event, and the sweeper's pass reads none (K-69, K-74).
control-plane-api: the supplied sweeper is re-emitted with the scope alarm's drain flag.
