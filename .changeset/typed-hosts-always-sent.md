---
'@substrat-run/control-plane-api': patch
---

The control plane no longer reads `CONNECTION_TYPED_HOSTS`: a call always carries the address its connection's customer typed in, as it did with the setting unset. **A deployment that set it to `off`** deploys a router and an egress worker from the release of 2026-12-20 or later before this control plane. `VerticalConnectorDeps.typedHosts` is unchanged.
