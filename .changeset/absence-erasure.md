---
'@substrat-run/engine-absence': minor
---

A subject erasure blanks the notes on the person's absence entries and requests, and a subject access lists those rows. The entries, requests and balances stay. `absenceEntities` gains `absence-entry` and `absence-request`, with `note` erasable, so an app's own event about one of them may not carry `note`. No migration.
