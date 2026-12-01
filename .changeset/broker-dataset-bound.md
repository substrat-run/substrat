---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

The delivery broker's points reach a trace (#3628): the uploader binds the broker's Analytics Engine dataset on every pushed app (`brokerTelemetryDataset`), the control plane takes one setting, `BROKER_ANALYTICS_DATASET`, for both the binding and the trace read, and a trace reads broker points only from the tenant's own apps.
