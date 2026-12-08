---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A push's source goes to the builder as the control plane received it, rather than parsed, serialised again and encoded, so the deploy route holds the snapshot twice at its peak rather than three times. A push of about 34 MB or more went over the control plane's memory limit and failed with Cloudflare error 1102. `SourceBuildService.build` takes the received request as an optional fourth argument.
