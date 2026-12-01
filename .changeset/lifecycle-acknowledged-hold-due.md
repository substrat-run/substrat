---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

Stop re-delivering a lifecycle hold that a scope's deployment has already acknowledged on every scheduled pass, behind `LIFECYCLE_OWNER=tenant` (off by default). A lifecycle receipt now records the deployment that acknowledged it. The heal delivers nothing to an acknowledged hold whose scope is still served there, and hands one whose scope has moved since (or whose receipt names no deployment) to its `lifecycleRetryOwner`, where `retryLifecycle` delivers it to the deployment that serves the scope now. A hold not acknowledged yet, and tenant-record asks, stay in the heal.
