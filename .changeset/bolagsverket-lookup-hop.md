---
'@substrat-run/contracts': minor
'@substrat-run/control-plane': patch
---

A connector's `dispatch` call may carry its credential's binding (`credentialBinding`), and a failed answer may carry what it landed before it failed (`land`), so a lookup placed on a connector's own script leaves the same rows and the same error as it does in process (D-73's Bolagsverket pilot, #3377). The control plane sends Bolagsverket's lookup to its script only behind `CONNECTOR_DISPATCH_HOP`, and times it both ways behind `CONNECTOR_HOP_TIMING`; neither is set in any environment.
