---
'@substrat-run/contracts': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

The platform's sweeper reports the schedule runs that succeeded in one pass as one report, each its own entry, instead of one report per scope; failed, held and deferred runs are still reported at once
