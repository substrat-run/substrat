---
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/contract-tests": patch
"@substrat-run/control-plane-api": patch
---

An earlier major's end date is measured from the same instant its supersede is recorded at, so it is never a millisecond short of K-65's 90 days (#3539). `SupersedeMajor` now carries `supersededAt`, `supersedeMajor()` builds the pair from one instant, and both adapters record that instant and refuse an end under 90 days from it.
