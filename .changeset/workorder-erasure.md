---
'@substrat-run/engine-workorder': minor
---

A subject erasure blanks a work order's description when the person is its customer, and the notes on time and material when the person reported them or is the order's customer. Title, state, hours and quantities stay. `workorderEntities` gains `workorder-time-entry` and `workorder-material-line`. An app stops building if its own event about a work order carries `description`, or one about a time entry or material line carries `note`: take the field off the event. No migration.
