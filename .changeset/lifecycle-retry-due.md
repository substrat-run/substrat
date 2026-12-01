---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

Let a tenant's alarm retry a failed lifecycle delivery, behind `LIFECYCLE_OWNER=tenant` (off by default). A delivery that fails makes its retry due on the tenant's object, which delivers it again on the directory's back-off, and the scheduled pass's lifecycle heal only hands over the scopes it finds owed a retry. A host takes the owner as `lifecycleRetryOwner` and runs a retry with `retryLifecycle`.
