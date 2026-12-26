---
'@substrat-run/cli': patch
'@substrat-run/vertical-host': patch
---

An app whose routes run in their facet is refused at build when its routes call the platform's relay, naming the helper and what to use, instead of failing at the first request. The helpers (`listBindings`, `mailInAddress`, `listConnectLinks` and the rest) now say what is missing when they have no platform address.
