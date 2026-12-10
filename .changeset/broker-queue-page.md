---
'@substrat-run/contracts': patch
---

`queueView` reads a deployment's queue page, whose `content` and `environment` it decides itself, instead of refusing it as an unrecognized key (#3877).
