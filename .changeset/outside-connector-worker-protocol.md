---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

An approved outside connector release can be called (#2614). Contracts define the connector worker protocol, major 1 (`outsideConnectorCallRequest`, `outsideConnectorCallPath`, `outsideConnectorResultOf`): the D-73 call narrowed to the declared roles, never a credential value, no configuration. `callOutsideConnector` admits the release on every call, refuses an undeclared role, sends through a transport it is handed and refuses an answer outside the protocol. The control plane keeps release bytes behind `OUTSIDE_CONNECTOR_RELEASES=on`, off by default; without it the routes answer 501 as before.
