---
'@substrat-run/adapter-cloudflare': minor
---

The directory cut-over (K-68 step 3e) moves a connection's grants into a cut-over tenant's own directory object, keyed in both stores by (connection, permission, target). Behind `DIRECTORY_CUTOVER`, off by default.
