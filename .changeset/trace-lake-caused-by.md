---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

A trace follows the lake's own links (#3628): beyond the events its calls emitted, the trace read follows `caused_by` through the tenant's lake, up to three rounds, so an event a consumer emitted in another of the tenant's apps is a hop even where no log line names it. An event hop carries its `eventId` and the `causedBy` it names, and the dashboard shows it under its cause. A trace older than Workers Logs keep its lines answers `expired` for the lines and the lake, instead of an empty trace.
