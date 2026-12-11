---
'@substrat-run/control-plane-api': patch
---

A reap that takes a backup refuses (409, nothing wiped) when the copy holds none of the app's data, or when a kept copy in another script would be wiped without being in it. `backup: false` is the way past both.
