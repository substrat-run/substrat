---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

A staff read shows what a tenant's due-work object holds: `GET /tenant-due/evidence?tenant=<id>` adds, per named tenant, its rows by kind, how many are past their time, the oldest time and the alarm stored, or says the object is unread. It is a plain read: it sets, moves and deletes no alarm and runs nothing.
