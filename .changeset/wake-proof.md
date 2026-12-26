---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/kernel': patch
---

A scope that last passed its migration pass with nothing to apply and nothing to repair leaves a stamp, and a wake of the same script over the same journal reads neither the whole journal nor the whole schema catalogue. Any change to the registered migrations or plans, the journal, the script that last woke the scope, or a stamp a day old runs the whole pass as before; a script with no version id neither writes nor trusts one. The stamp is store-local, so a dump does not carry it.
