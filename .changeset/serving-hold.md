---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": patch
"@substrat-run/router": patch
---

D-88's serving hold: `HostAdmin.setServingHold` holds every tenant a team's payer pays for until a given instant, and a tenant provisioned under a held team is held too. A held tenant's routes answer 503 with `Retry-After` at the hold's end, and its peer calls are refused. Nothing sets a hold yet.
