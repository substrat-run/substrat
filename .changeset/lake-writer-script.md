---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

The broker's lake receiver can ship a scope's events from the app's own script, sealed and stamped through the platform's sealer, where the uploader bound the outbox stream and the sealer (K-74). The Pipelines event sink moves into the kernel; control-plane-api re-exports it.
The writer splits a batch into seal calls under both of the sealer's bounds, `LAKE_SEALER_MAX_ITEMS` and `LAKE_SEALER_MAX_CHARS` (now in contracts), so a backlog of large payloads is not refused as one call.
