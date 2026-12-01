---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

Let a tenant's alarm make a scope's first lifecycle delivery after a directory restore, behind `LIFECYCLE_OWNER=tenant` (off by default). The scheduled pass's lifecycle heal hands each live scope that has acknowledged nothing in the restored epoch to its `lifecycleRetryOwner` instead of delivering it, and `retryLifecycle` delivers it; one that fails is retried on the directory's back-off from then. Holds and tenant-record asks stay in the heal.
