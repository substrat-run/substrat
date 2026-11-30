---
'@substrat-run/vertical-host': minor
'@substrat-run/model-emit': minor
---

vertical-host: `workerDoor` takes a vertical's own options: `me` (what `/api/me` adds), `inviteLinks` (the invite-link routes, behind the vertical's admin gate) and `members` (the platform's member verbs), which a vertical that takes its people from another app may not name.
model-emit: `renderEntry` takes a `door` module, whose `DOOR` is spread into the generated entry's `workerDoor`, typed by the `EntryDoor` it exports, and a `host` module, whose `configureHost(host)` runs on every host the entry builds.
