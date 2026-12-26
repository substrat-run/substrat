---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A copy of a scope marked as carried away is refused as a source: a move onto another script, a backup and a snapshot refuse it (412) instead of storing or routing an empty copy, a restore into it and an export of it are refused (409) with nothing written, and a promote skips the safety copy of such an install and names it in `safetyCopiesSkipped` instead of refusing.
