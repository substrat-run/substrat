---
'@substrat-run/control-plane-api': minor
---

A push answers with a warning when its bundle is older than what the control plane's settings ask of it: its scope drains still ask with the shared credential while the platform gives the drain binding (an `@substrat-run/adapter-cloudflare` before 0.260), or it keeps no nonces where the signed wire is live (before 0.163). The push still succeeds; the CLI prints each warning.
