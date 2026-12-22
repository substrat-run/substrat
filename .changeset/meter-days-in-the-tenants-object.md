---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/kernel': minor
---

A tenant whose directory is cut over takes, lists and prunes its daily meter readings in its own object, the twentieth family (K-68). The pass takes the day in the directory over every other tenant and asks each cut-over tenant's object for its row. A later pass of the day asks again for a row still outstanding. The kernel adds `recordPassMeterDayRow`, `pruneTenantMeterDayRows` and `billingRollupHorizon`, and `recordMeterDayRows` and `pruneMeterDayRows` take the tenants another store handles. Off until `DIRECTORY_CUTOVER` is on.
