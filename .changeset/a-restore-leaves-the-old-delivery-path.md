---
"@substrat-run/control-plane-api": patch
---

With `brokerHandOffRequired`, a suspended or archived app whose version still needs the old delivery path is copied and moved onto the version its app serves now before it is active again. Where it cannot be moved, the unsuspend or unarchive is refused (`scope_needs_drain`) and the app stays as it was.
