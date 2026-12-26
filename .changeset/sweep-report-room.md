---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
'@substrat-run/contracts': patch
---

The sweeper's schedule reports have a room of their own: a scope whose module intents fill `MAX_PENDING_PLATFORM_REQUESTS` still reports how its schedules ran, and the reports no longer take places a module intent needs (`MODULE_INTENT_ROOM_SQL`, one count for both hosts). A scheduled pass's `purgeRequests` counts only the module intents its purges enqueued, not the deliveries their events route, which have a room of their own.
