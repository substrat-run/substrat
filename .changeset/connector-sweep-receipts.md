---
'@substrat-run/control-plane': patch
---

Keep the connector sweep pilot's evidence for 90 days. Where the tenant due index is bound and `CONNECTOR_SWEEP_OWNER` selects a connection, each selected connection's sweep outcome is recorded under the path that ran it (`connector-alarm`, or `connector-pass` for the pass's fallback), and each checked pass's wake counts as `connector-wake`. Staff read them at `GET /tenant-due/evidence`. Unset, nothing is recorded.
