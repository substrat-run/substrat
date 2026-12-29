---
'@substrat-run/control-plane-api': patch
---

A keyed connector's stored-connection probe is handed `recordUse`, so a probe answered by a connector's own script can have its uses recorded against the connection it was for. A connector served in process never calls it.
