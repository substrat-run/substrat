---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

The egress gate refuses every address literal as a platform rule (`isEgressAddressLiteral` in `judgeEgress`), and `defineEgressGate` given no deny list is fed the platform's from `SUBSTRAT_PLATFORM_DOMAINS`, refusing every call when it names none. The packaged gate is re-emitted. The gate is still bound nowhere.
