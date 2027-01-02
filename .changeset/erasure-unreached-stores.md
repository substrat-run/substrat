---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

An erasure's receipt and status name the tenant databases and buckets of the app that it does not reach (`unreachedStores`), and an erasure owed at a removed install stays owed while a store its app declared is there.

An erasure's status is no longer `done` for an app that declared such a store: it stays `done-here`, so a caller waiting for `done` should read `stillOwed.unreachedStores` instead. The `ATTACHMENTS` bucket is named and does not keep the status open.
