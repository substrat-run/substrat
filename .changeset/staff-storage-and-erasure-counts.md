---
'@substrat-run/control-plane-api': minor
---

Staff can read which storage classes and bindings a version declares (`GET /verticals/:slug/versions/:id/storage`), and how many erasures have landed and are owed per team and app, without any person's id (`GET /subject-erasures/counts`).
