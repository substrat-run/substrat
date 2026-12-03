---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane': patch
---

The connector call contract gains a connection-level `send` role: one message sent as a connection, with each attachment named by file and size and its bytes handed beside the call in process, answered as `connectorSendResult`. Microsoft 365's send through the email relay is now that call, made in the control plane's process; the relay still chooses the connection, reads the attachments and decides retries from the provider's status. A vertical-defined connector refuses a `send` call.
