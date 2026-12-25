---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

Reaping a team revokes its connections in the reap's own unit, through the ordinary revoke, and deletes their sealing keys and the team's unspent connect links; the reap's audit row names the connections it revoked. A team with many connections is revoked over several reaps, a bounded number each. The connector sweep (through a new optional, unaudited `HostAdmin.tenantStatusOf`) and opening a connection now skip a team that is not active, and a suspended team keeps its connections for its return. A directory restore over a reaped team brings none of its credentials back.
