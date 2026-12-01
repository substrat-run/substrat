---
"@substrat-run/contracts": minor
"@substrat-run/control-plane": patch
"@substrat-run/connector-bolagsverket": patch
---

A first-party connector call's `dispatch` (`connectorScriptCallRequest`) may carry the deployment's configuration (`config`), as its probes do — optional, so a dispatch without it reads as before. The control plane sends Bolagsverket's environment on its dispatch, so a lookup is answered from the call alone rather than from configuration handed beside it (#3377).
