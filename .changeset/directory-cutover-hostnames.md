---
'@substrat-run/adapter-cloudflare': minor
---

A cut-over tenant binds, issues and unbinds its hostnames first in its own directory object, recording each name's registry claim with the binding, behind the off-by-default directory cut-over switch (K-68 step 3e).
