---
'@substrat-run/adapter-cloudflare': patch
---

The router's read model keeps a cut-over tenant's routes once the directory's copy of its rows is gone, reading them from the tenant's own directory object instead of unpublishing them (K-68 step 3f).
