---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
---

A page may open a signal socket at `GET /api/reads` and name the reads it shows; the scope object tells it which one to ask for again after a commit, and how far it may trust the socket for each (#4361 row 6). Behind `SUBSTRAT_READ_SIGNALS`, off unless set to `on`; with it off the socket answers `501` and the page polls as before. A refused read in a batch now carries a token.
