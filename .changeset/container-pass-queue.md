---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

A container job's passes that wait for a slot (its `maxConcurrent`, five when it declares none) are now parked an hour at no cost while they wait, where each look wrote every waiter a minute ahead, and they start in the order the runs asked: the write that ends a pass makes the oldest waiting runs that fit the free slots due, in its own transaction. The wait is kept on the run (a new empty column `queued_at` on the scope's job runs, added when a scope next opens). A run is never left for good: it is due by itself within the hour, so an app rolled back to code that does not know the queue runs it, and a job removed by a promote ends it as any run of a job nobody places. A job that declares nothing behaves as before, except that its waiting runs no longer cost a write each minute and no longer overtake each other.
