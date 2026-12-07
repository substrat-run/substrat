---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

Re-check the approval key on a process's held entity when the approved operation runs. A revoked approval key stops the process and uses its existing compensation path.
