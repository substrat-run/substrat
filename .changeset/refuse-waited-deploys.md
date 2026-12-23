---
'@substrat-run/control-plane-api': minor
---

`createControlPlaneApi` takes `waitedDeploys: 'refuse'` (D-66), off by default: a deploy whose client does not ask to have the build accepted is answered 426 naming the CLI release that does, and nothing is built.
