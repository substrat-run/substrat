---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/contracts': patch
---

A skipped schedule run says why it was skipped, each run by its own reason (`ScheduleRunReport.runs[].reason`), and names the full platform-request queue only for a purge deferred because it was full; a skip no reason covers writes no row. The sweeper's schedule reports have a room of their own: a scope whose module intents fill `MAX_PENDING_PLATFORM_REQUESTS` still reports how its schedules ran, and the reports no longer take places a module intent needs (`MODULE_INTENT_ROOM_SQL`, one count for both hosts). A scheduled pass's `purgeRequests` counts only the module intents its purges enqueued, not the deliveries their events route, which have a room of their own.
