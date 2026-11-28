---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
---

Subject erasure reaches the delivery broker's stored messages (#3484): a scope's erasure redacts every copy its broker holds, a late handoff of an erased subject is stored redacted, and a broker that cannot erase refuses the erasure before the key.
