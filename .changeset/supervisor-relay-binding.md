---
'@substrat-run/control-plane-api': minor
---

The uploader can give a pushed script the broker relay's hosted transport (#3491): with `supervisorRelay: { service }` set, every script that carries the platform's delivery broker is bound to the router's `SupervisorRelayCalls` as `SUBSTRAT_BROKER_RELAY`, with the app and the version's declared `substrat.calls` in the binding's props. Unset, nothing is bound. `VerticalBundle` carries the version's `calls`.
