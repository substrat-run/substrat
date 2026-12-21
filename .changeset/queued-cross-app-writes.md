---
"@substrat-run/contract-tests": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/builder": patch
---

A write in another app is queued (D-90). contract-tests exports its process module (`processMod`, `PROCESS_MODULE_ID`, `PROCESS_START_KEY`, `PROCESS_WRITE_KEY`, `QUEUED_PROCESS_PEER`) for a suite outside the package. control-plane-api's tests hold a queued write end to end on the pure host: a receipt when the caller commits, done or refused afterwards with the outcome event in the calling scope, and a revoked grant refusing the next call and stopping a started process before its next step. The builder studio tells a plugin to queue a change in its app from module code and to call the app directly only to read.
