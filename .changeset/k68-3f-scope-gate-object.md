---
'@substrat-run/adapter-cloudflare': patch
---

The scope gate and a scope's erasure epoch read a cut-over tenant's own directory object, so neither needs the directory's copy of it (K-68 step 3f).
