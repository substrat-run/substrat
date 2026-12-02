---
"@substrat-run/contracts": minor
---

A provider-neutral calendar vocabulary (#3562): `calendarEventChange` (an event as it stands, or `removed`, keyed by `eventId`; a series arrives once with its `RRULE`/`RDATE`/`EXDATE` lines, a changed or cancelled occurrence as an event of its own naming its `seriesId` and `originalStart`), `calendarTime` (a whole day, or an instant with its offset and the zone the source named) and `taskChange` (a task as it stands, or `removed`). The iCal connector lands the first; the Google connectors will land both.
