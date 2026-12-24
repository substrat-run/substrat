---
"@substrat-run/vertical-auth": minor
"@substrat-run/model-emit": minor
---

`mountSession` takes `unbound`: `/api/me` then answers `signed-out` and `no-access` (signed in, no seat here) instead of 401, and `substrat.client.session: { "unbound": true }` types both in `me()`.
