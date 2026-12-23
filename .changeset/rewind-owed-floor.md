---
'@substrat-run/adapter-cloudflare': patch
---

A forced rewind of a cut-over tenant's directory object no longer lets the directory skip the writes the object makes after it: each is numbered above what the directory applied and above the ledger the rewind took back, and the rewind's answer counts the owed writes it lost.
