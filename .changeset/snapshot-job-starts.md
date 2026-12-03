---
'@substrat-run/control-plane-api': minor
---

`snapshotStoreJobs` also takes a predicate over a scope's tenant and app, and `snapshotStoreJobStarts` builds one from exact `<tenant id>:<vertical slug>` pairs (`SNAPSHOT_STORE_JOBS`, #2854); a malformed value admits nothing. The option now decides starts only: wherever `storeMoveJobs` is, a snapshot job already started is continued, finished and read whatever the option says later.
