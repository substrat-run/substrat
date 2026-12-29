---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

A staff read shows what a tenant's due-work object holds: `GET /tenant-due/evidence?tenant=<id>` adds, per named tenant, its rows by kind, how many are past their time, the oldest time and the alarm stored, or says the object is unread. It is a plain read: it sets, moves and deletes no alarm and runs nothing.

`GET /tenant-due/evidence?directory=1` adds the same for the directory object: the alarm stored and, per kind of work it arms for, whether it waits, how many, and its due time where one is kept (`no due time kept` where not). Also a plain read.
