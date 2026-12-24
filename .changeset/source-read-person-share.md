---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Reads at the customer's storage (#4315), behind the switch that is off: one person's hourly share of an install (600 read links, 300 `process` calls) is also counted across every scope of the install when a proof is redeemed, so a person in many scopes cannot use up the install's hour alone. `SourceReadRelayOptions.withinPersonCap` asks it; over it the answer is `rate_limited`.
