---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/contracts": minor
---

D-85: a scope can record each container pass (what it ran on, from when to when, how it ended), read back with `jobPasses`, behind a switch that is off by default (`passRecords`, `SUBSTRAT_PASS_RECORDS=on`), and a pass is priced from a dated rate whose figures are a placeholder of 0 (`containerPassPriceOf`).
