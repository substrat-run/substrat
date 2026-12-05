---
"@substrat-run/adapter-cloudflare": patch
---

Add the egress gate's entrypoint (`src/egress-gate.ts`), bound nowhere: a facet's call judged by host and method with contracts' `judgeEgress`, an admitted call handed on unchanged, and a refusal answered 403 with nothing sent.
