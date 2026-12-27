---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

An owed subject erasure (#37) is tried from its tenant's alarm too (K-69's `erasures` item), armed when the erasure is held or kept owed. `HostAdmin.dueOwedErasures` takes an optional tenant, and the new optional `HostAdmin.claimOwedErasure` claims a due row before each try, counting it, so the scheduled pass and the alarm running at once try a row once, and a try that dies after its claim keeps its count and the week alert. `OwedErasureAttempt` takes `claimed`, so the try's record does not count it twice. The pass arms the item for each tenant whose due row it meets.
