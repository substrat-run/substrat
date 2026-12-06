---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

A version can carry a retirement date (`VerticalVersion.retiresAt`) for a version that holds back the retirement of the platform's shared credentials (#3374 decision (c), K-58 step 7). Staff set it with `HostAdmin.setVersionRetirement`, or `POST /verticals/:slug/versions/:id/retirement` while the control plane's `versionRetirement` is `on` (off by default). It must be at least 90 days out, it is never moved earlier, and each change is audited. The date is shown on the owner's version list and in the release notice of every install that runs the version (`retirement`). Nothing happens at the date.
