---
'@substrat-run/adapter-cloudflare': minor
---

A tenant whose directory is cut over keeps its lifecycle rows, stores, erasure keys and support sessions first in its own object (K-68). Off until `DIRECTORY_CUTOVER` is on.
The directory backfill and the directory comparison each log one line of counts when a run ends.
