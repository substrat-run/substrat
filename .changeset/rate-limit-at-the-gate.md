---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
---

The egress gate can limit how often one team's app calls one host. A call over the limit answers 429 with `retry-after`, and a connector sees it as the platform's refusal, not the provider's. `judgeEgress` no longer takes the limit: the gate asks it last.
