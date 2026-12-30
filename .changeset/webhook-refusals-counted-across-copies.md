---
'@substrat-run/control-plane-api': minor
---

Webhook calls to an app-defined connector that are refused for the caller's own fault are counted per caller and connection across the control plane's copies, through a rate-limit binding (`CONNECTOR_WEBHOOK_FAULTS`). A 429 on that route carries `Retry-After`.
