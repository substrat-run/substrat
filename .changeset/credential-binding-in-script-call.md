---
'@substrat-run/contracts': minor
'@substrat-run/router': patch
'@substrat-run/control-plane': patch
---

D-81 inside a connector's own script (B16), off by default: a probe to a first-party connector script may carry the connection's credential binding (`credentialBinding`, `connectorScriptCredentialBinding`), which the script enforces. The router's `ConnectorCalls.describeScript` asks a script what its version declares (`CONNECTOR_DESCRIBE_PATH`, `connectorScriptDescription`, `connectorScriptDescribeTarget`) with no credential and no egress host; the control plane sends an enforced provider's probe to its script only when the script declares it, and keeps it in process otherwise.
