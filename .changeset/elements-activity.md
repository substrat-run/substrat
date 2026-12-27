---
'@substrat-run/elements': minor
---

`<sub-activity>`: one record's timeline, newest first, a page at a time — what happened, when and by whom. The app's read is passed as a function (`source.load`); an entry is `{ id, type, occurredAt, who? }` with `who` the words to show, decided by the app's operation per caller, and an entry without one reads "Someone", and an event type without a label from the app reads "made a change". At `@substrat-run/elements/activity` and `/activity-model`; `ActivityLabels` and `registerActivityLabels` for its words.
