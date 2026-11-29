---
'@substrat-run/control-plane': patch
'@substrat-run/connector-bolagsverket': patch
---

Bolagsverket runs over the one connector call contract: the control plane hands it one connection per call and no `HostAdmin`, in process, and holds its bindings itself.
