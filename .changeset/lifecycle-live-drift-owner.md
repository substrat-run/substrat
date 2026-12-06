---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane': patch
---

With a lifecycle retry owner, a live scope's lifecycle delivery that never ran is the tenant alarm's: the heal hands it over instead of delivering it. A hold not acknowledged yet is still delivered by the heal.
