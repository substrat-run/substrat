---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
---

Platform costs split the dispatch namespace's scripts per app and tenant: `wfp_script_days` is a new cost dimension (measured and attributed, never billed), and the staff reading carries an `unbilled` block with each tenant's scripts at list price. The namespace's script list is now read by cursor, which also corrects `dispatchScripts` (the page-number list it was counted from answered the same first page again, so the count stopped at 100).
