---
'@substrat-run/engine-absence': minor
---

A subject erasure blanks the notes on the person's absence entries and requests, and a subject access lists those rows. The entries, requests and balances stay. `absenceEntities` gains `absence-entry` and `absence-request`. An app stops building if its own event about one of them carries `note`: take the field off the event. No migration.
