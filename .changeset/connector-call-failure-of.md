---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
---

`connectorCallFailureOf` reads a connector's caught error as the drain does (status, who refused, code), and a failed call answer may carry the permission key a platform refusal names, which `ConnectorCallFailed` keeps for the attribution.
