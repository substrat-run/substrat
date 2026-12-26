---
'@substrat-run/connector-scrive': minor
---

The connector answers `protocol.signatures-reminded` by asking Scrive to remind the document's unsigned parties, and settles the delivery at once, recording the reason on the row, when Scrive says the document is no longer pending. A server error or a transport failure is retried.
