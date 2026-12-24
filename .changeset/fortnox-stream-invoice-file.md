---
'@substrat-run/connector-fortnox': minor
'@substrat-run/control-plane': patch
---

connector-fortnox: an invoice file of 1 MiB or more, whose response states its length, goes to the app as a stream and is never held whole or copied (#4471). A smaller file, or a response with no stated length or with a `Content-Encoding`, is read whole as before. A deployment that predates the streamed route answers 501 and stores nothing; the file is then fetched again for the buffered route, and the rest of that pass reads whole. `FortnoxApi.archiveFile` is unchanged; `openArchiveFile` is new.
