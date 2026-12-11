---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
'@substrat-run/cli': minor
---

A named environment holds a scrubbed recording of a connector's calls, one per provider (D-93): `substrat environment connector-recording <name> <provider> <file>`, `HostAdmin.setEnvironmentConnectorRecording`, `PUT`/`DELETE /verticals/:slug/environments/:name/connector-recordings/:provider`. Production holds none. What answers from one is a separate choice.
