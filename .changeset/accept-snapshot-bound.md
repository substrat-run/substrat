---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A push that asks for an answer at once (`substrat push --async-build`) with submitted source over 8 MiB of base64 (`ACCEPTED_SOURCE_BYTES_MAX`) is built while its client waits, as the deploy route already does when it cannot accept, instead of failing with a 502 when the builder could not keep the snapshot. The staff route `POST /verticals/:slug/builds` refuses such a snapshot with a 413.
