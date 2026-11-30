---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

WooCommerce runs over the one connector call contract: the control plane hands it one opened connection per call and no `HostAdmin`, in process, and holds its bindings, its choice of connection and its landing-key wait itself (`keyedSweeper`, `keyedDispatch`, `keyedInspection`, `keyedBindings`).
