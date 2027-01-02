---
'@substrat-run/engine-booking': minor
---

A subject erasure blanks a reservation's note when the person was a participant on it, or made it and nobody else was on it. The slot, the state and the participants stay, and a resource's name is kept. `bookingEntities` gains `booking-participant`. An app stops building if its own event about a reservation carries `note`: take the field off the event. No migration.
