---
'@substrat-run/vertical-host': minor
---

An MCP tool call to an operation declared to wait waits for the process it starts, as its route does, and answers `{ outcome: 'done', result, run }` or `{ outcome: 'accepted', handle, result }`. Beside such tools the endpoint lists `run_status`, which reads a run by that handle.
