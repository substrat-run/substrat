---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
---

The egress gate takes a release only on a platform host of 0.313.0 or later (`EGRESS_GATE_HOST_FLOOR`, `gateHostState`), the first whose scopes each have an isolate of their own while the gate is on. An older build stays trusted for everything else. The wire readiness report names each script's host build and its state.
