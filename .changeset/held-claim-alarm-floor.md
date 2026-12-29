---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

A scope's alarm that finds a due schedule held by another caller's run asks again after a minute, rather than a cadence on, so a run that ends without being recorded is made within about a minute of that claim ending, and one another caller ran meanwhile is next asked for at its due time, also while another module's schedules are switched off on the scope; a schedule refused at the door still waits its cadence. A host's schedule report counts those runs as `claimHeld`.
