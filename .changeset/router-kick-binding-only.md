---
'@substrat-run/router': patch
---

The router's drain kick goes over the control plane's `RouterKicks` entrypoint only; a router without that binding sends no kick, and the sweep drains the scope.
