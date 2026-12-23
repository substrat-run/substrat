---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/kernel': patch
'@substrat-run/control-plane': patch
---

The failure ledger is read by scope and operation through an index, so a lookup that finds nothing no longer reads every row. Existing directories build it on their next start. The scheduled pass looks up an expiring snapshot its deployment does not hold once a day instead of every fifteen minutes.
