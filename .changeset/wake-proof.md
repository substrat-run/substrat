---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/kernel': patch
---

A scope that last passed its migration pass with nothing to apply and nothing to repair leaves a stamp, and a wake of the same script over the same journal, within the hour, reads neither the whole journal nor the whole schema catalogue. A changed migration or plan, a moved journal, a missing search index, another script having woken the scope since, or a stamp an hour old runs the whole pass as before; a script with no version id neither writes nor trusts one. The stamp is store-local, so a dump does not carry it. What a round trip through code that ignores the stamp can leave, such as older guard triggers, is repaired within the hour. The kernel exports `entityStateGuardVersion`.
