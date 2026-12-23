---
'@substrat-run/control-plane': patch
'@substrat-run/contracts': patch
---

The control plane's worker deploys minified, so an idle isolate holds about 15 MB less of its 128 MB.
