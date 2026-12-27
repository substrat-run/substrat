---
'@substrat-run/adapter-cloudflare': patch
---

The sweeper's drain kick cancels the control plane's answer body, which it never reads, instead of leaving the request open.
