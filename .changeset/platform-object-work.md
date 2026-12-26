---
'@substrat-run/adapter-cloudflare': minor
---

The control plane's own objects (`ControlPlaneDO`, `TenantDirectoryDO`, `DirectoryRegistryDO`) count the rows each RPC method, alarm and cold start reads and writes, as points in the scope-work dataset, so Cloudflare's per-class totals can be split by method. An object counts nothing without a `PLATFORM_OBJECT_WORK` dataset binding, writes no row of its own and never waits for or fails on a point. `meterPlatformEntries`, `platformObjectWork` and `ASYNC_LOCAL_STORAGE_GLOBAL` are exported for an object of the platform's own.
