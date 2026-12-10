---
'@substrat-run/connector-planima': minor
'@substrat-run/connector-fortnox': minor
---

A failed call answers `ok: false` with its status, who refused and the platform's code (contracts' `connectorCallFailureOf`) and is never thrown: `rethrow` is gone from the call's deps. The contracts peer floor rises to 0.234.0.
