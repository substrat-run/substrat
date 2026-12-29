---
"@substrat-run/control-plane-api": patch
---

Moving an install onto its app's serving script writes its route and its version in one step, so a failure between the two no longer leaves the old version on record. A move that a promote or a bind overtook is refused, and nothing is moved.
