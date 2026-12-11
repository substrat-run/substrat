---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': minor
---

A named environment holds secret settings of its own (D-83, #3530). A setting the version it serves declares secret is given with `substrat environment set <name> <KEY>`, which asks for the value without echo or reads it from stdin, or on the environment's Settings tab. It is sealed before it is stored, listed by name only and never shown again, and delivered to the environment at once and on every serve; production's secrets are never carried. `KEY=value` is refused for a secret key and stores nothing. `HostAdmin.setEnvironmentSecret` and `openEnvironmentSecrets` are new, `setEnvironmentSetting` answers `hadSecret`, and an environment lists `secrets`. One new directory table, `environment_secrets`, empty until a secret is set.
