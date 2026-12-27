---
'@substrat-run/adapter-cloudflare': patch
---

A scope's wake that throws before it has stored its next look (reading the work it asks about, or storing the look) now arms a recovery 15 minutes out for the look it held, as the alarm's other steps do, so a scope nobody calls no longer waits for the control plane's pass. A retried alarm (one the runtime ran again because its run did not finish) arms the next look first, so a scope whose alarm keeps ending where no catch sees it is not left to the runtime's cap on retries. Takes effect with each app's next version built on the new adapter.
