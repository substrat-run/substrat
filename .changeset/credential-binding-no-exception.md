---
"@substrat-run/control-plane": patch
"@substrat-run/connector-bolagsverket": patch
"@substrat-run/contracts": patch
---

D-81: a platform connector's credential binding is enforced for every provider with no exception. `CREDENTIAL_BINDING_OBSERVE` is removed (a value still configured is ignored), so Bolagsverket's client secret is refused before it is sent anywhere but its token host, in process and in its script, which now holds a call that carries no binding to its own declaration. The hop comparison (`PROBE_CONNECTOR_HOP`) is removed with it, its timing read in TEST on 2026-12-23.
