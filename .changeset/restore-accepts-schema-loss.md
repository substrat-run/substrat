---
'@substrat-run/cli': minor
'@substrat-run/control-plane-client': minor
---

`substrat scope restore --accept-schema-loss <reason>` loads a backup the platform refuses for its indexes, triggers or views, and the admin log records the reason. `RestoreBody` takes `acceptSchemaLoss`.
