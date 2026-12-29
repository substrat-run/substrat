---
'@substrat-run/adapter-cloudflare': patch
---

A copy job's next step is set at least 1 ms after the step that asks for it: a next alarm is always set later than the one running.
