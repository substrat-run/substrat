---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
---

Platform costs now count the scripts in the dispatch namespace (Cloudflare's per-script fee) per app and tenant, and the staff reading carries an `unbilled` block: cost at list price that no rate card charges to a tenant. `wfp_script_days` is a new cost dimension; it is measured and attributed, never billed.
