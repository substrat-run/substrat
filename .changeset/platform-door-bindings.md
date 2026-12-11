---
'@substrat-run/control-plane': patch
'@substrat-run/router': patch
---

The router's drain kick and the control plane's calls to the social relay go through their named entrypoints: the two bindings are added (K-58, #3374).
