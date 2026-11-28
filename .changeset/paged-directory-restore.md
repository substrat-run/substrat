---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

A directory restore reads its copy a page at a time (#3494). Today's copies are hundreds of megabytes, more than an isolate holds and far more than the 32 MiB one RPC carries, so `POST /directory/restore` could not restore any of them. The R2 store hands out a copy's pages (`pages`), and `HostAdmin.restoreDirectoryPaged` restores from them. The Durable Object host stages each piece in the directory (`stageRestorePage`) and then replaces the directory from the stage in one transaction (`commitStagedRestoreAndAudit`), with the same refusals, epoch and audit row as before. A restore that fails part-way leaves the directory as it was. `loadDirectoryDump` takes rows from any source that knows its length (`DirectoryDumpRows`), and the restore contract suite checks a paged restore against a whole one.
