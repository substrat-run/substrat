---
'@substrat-run/vertical-host': minor
'@substrat-run/cli': patch
---

A route that runs in its facet can make the source calls: `door.platform.uploadSourceItem`, `presignSourceItem` and `processSourceItem`, and `mountSourceUpload` and `mountSourceItemOpen` take them as `relay`. Only control data crosses the handle. The build refusal for these helpers now points at `door.platform`, and no longer refuses the two mounts, which a facet can use with `relay`.
