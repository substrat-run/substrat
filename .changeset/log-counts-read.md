---
"@substrat-run/control-plane-api": minor
---

A staff read of counts from the log store, `GET /observability/log-counts`: a fixed list of counts (the read-signals lines, requests to the live feed's path by script, the deploy-build lines, the calls up to the platform by family), read in parts of at most a day. A part that fails is named and the rest are still read; a count that could not be read is null with its cause, never zero.
