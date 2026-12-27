---
'@substrat-run/adapter-cloudflare': patch
---

A scope's wake that throws before it has stored its next look (reading the work it asks about, or storing the look) now arms a recovery 15 minutes out for the look it held, as the alarm's other steps do, so a scope nobody calls no longer waits for the control plane's pass. Takes effect with each app's next version built on the new adapter.
