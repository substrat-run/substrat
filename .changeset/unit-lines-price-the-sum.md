---
"@substrat-run/contracts": minor
"@substrat-run/kernel": patch
"@substrat-run/model-providers": minor
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/contract-tests": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/vertical-host": patch
"@substrat-run/control-plane": patch
---

Speech-to-text usage sums to the list price of all the audio sent (#4724). Each line now carries the rate it was priced at (`listUsdPer1TUnits`), and the usage summary prices the summed quantity once instead of adding rounded lines, so many short clips are no longer $0. Lines recorded before this keep their recorded price. An app picks it up when it upgrades `@substrat-run/vertical-host` and is pushed again.
