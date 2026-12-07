---
'@substrat-run/adapter-cloudflare': minor
---

A tenant whose directory is cut over (K-68 step 3e, behind `DIRECTORY_CUTOVER`, off by default) creates, re-seals, keys, uses, keeps connector state on and revokes its connections first in its own directory object, and reads them there. The directory routes a connection id to its tenant, is written after the object as the fallback, and refuses any other write of those rows. A connection's grants stay in the directory, and a revocation's cascade to them rides the object's write. A tenant already on keeps its connections in the directory until its next flip on.
