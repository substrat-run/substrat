---
'@substrat-run/control-plane-api': patch
---

Staff can upload a version's own script again, in place, as its push did (`POST /verticals/:slug/version-scripts/reupload`, a dry run unless `apply: true`): the same version, the shared values, nothing minted. It repairs a live version script whose service bindings a settings write left without their props. The re-wrap now reads the broker relay's targets the way a push does.
