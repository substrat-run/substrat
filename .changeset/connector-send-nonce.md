---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/router': patch
'@substrat-run/vertical-egress': patch
---

connector-scripts.md §5.2: a `send` placed on a connector's script carries a nonce the platform claims in the connection's own state, bound to the digest of the call's canonical body (`connectorScriptCallBody`), and the script's door consumes it once before it sends (`ConnectorSendNonceGate`, through the egress worker's `connector.substrat.internal` line). A replay, an expired nonce, another body, another connection and a consume after the call answered are refused. The router admits a send to a script only with a nonce and frames its attachments. As for a probe (D-81), a send reaches a script only where the script declares it enforces a binding carried in the call, which the send carries (`credentialBinding`). Off everywhere: no send is placed on a script until a registration declares one and `REMOTE_CONNECTORS` names it, and the egress worker's door is bound in no environment.
