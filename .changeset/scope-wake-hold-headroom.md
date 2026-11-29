---
'@substrat-run/control-plane-api': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
---

The platform-intent drain's check mode holds only the intents a scope's own wake has asked about since they were requested, and never holds in a scope that already holds half of the pending cap. Holding can then only delay an intent, never cause an operation to be refused. The kick coalescer's cleanup deletes only its own state.
