---
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': patch
---

Every upload gives its deployment the wire key lists once the control plane holds both: the per-app `WIRE_KEYS_ROLLOUT` setting is gone, and a control plane holding no list gives none and records `unconfigured` without refusing.
